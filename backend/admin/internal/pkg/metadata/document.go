// Package metadata defines the durable, versioned workbook import contract.
// Presentation settings are separate from physical types and join definitions.
package metadata

import (
	identifiers "admin/internal/pkg/identifier"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"reflect"
	"sort"
	"strings"
	"unicode"
)

const MaxDocumentBytes = 1 << 20

type Document struct {
	SchemaVersion          int                      `json:"schema_version"`
	Importable             bool                     `json:"importable"`
	Sheets                 []Sheet                  `json:"sheets"`
	LegacyMetadata         [][]string               `json:"legacy_metadata,omitempty"`
	GeneratedSearchColumns *[]GeneratedSearchColumn `json:"generated_search_columns,omitempty"`
}
type Sheet struct {
	Name         string        `json:"name"`
	SourceSheets []string      `json:"source_sheets"`
	Columns      []Column      `json:"columns"`
	CountColumn  string        `json:"count_column,omitempty"`
	ColumnGroups []ColumnGroup `json:"column_groups,omitempty"`
}
type ColumnGroup struct {
	Name    string   `json:"name"`
	Columns []string `json:"columns"`
}
type Classification struct {
	Level int    `json:"level"`
	Tag   string `json:"tag,omitempty"`
}
type Presentation struct {
	Apply bool `json:"apply"`
	Order int  `json:"order"`
}

func (p *Presentation) UnmarshalJSON(data []byte) error {
	var value struct {
		Apply *bool `json:"apply"`
		Order *int  `json:"order"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&value); err != nil {
		return err
	}
	if value.Apply == nil || value.Order == nil {
		if value.Apply == nil {
			return fmt.Errorf("presentation apply is missing or null")
		}
		return fmt.Errorf("presentation order is missing or null")
	}
	*p = Presentation{Apply: *value.Apply, Order: *value.Order}
	return nil
}

type Column struct {
	Name               string          `json:"name"`
	Label              string          `json:"label,omitempty"`
	Description        string          `json:"description,omitempty"`
	Example            *string         `json:"example,omitempty"`
	DataType           string          `json:"data_type"`
	PrimaryKey         bool            `json:"primary_key,omitempty"`
	ExternalSheet      string          `json:"external_sheet,omitempty"`
	DefaultColumn      string          `json:"default_column,omitempty"`
	Search             Presentation    `json:"search"`
	ShowInResults      Presentation    `json:"show_in_results"`
	ShowOnChemicalPage Presentation    `json:"show_on_chemical_page"`
	ShowOnSpeciesPage  Presentation    `json:"show_on_species_page"`
	Domain             string          `json:"domain,omitempty"`
	Reference          bool            `json:"reference,omitempty"`
	FactComment        bool            `json:"fact_comment,omitempty"`
	Smiles             bool            `json:"smiles,omitempty"`
	ListName           bool            `json:"list_name,omitempty"`
	Hidden             bool            `json:"hidden,omitempty"`
	Classification     *Classification `json:"classification,omitempty"`
	LinkTemplate       string          `json:"link_template,omitempty"`
	SetChoices         []string        `json:"set_choices,omitempty"`
	LegacyFlags        []string        `json:"legacy_flags,omitempty"`
}

// NormalizePresentation supplies deterministic source-column positions for
// historical flags without changing column order or immutable stored versions.
func (d Document) NormalizePresentation() Document {
	d.Sheets = append([]Sheet(nil), d.Sheets...)
	positions := map[string]int{}
	for i, sheet := range d.Sheets {
		d.Sheets[i].Columns = append([]Column(nil), sheet.Columns...)
		for j := range d.Sheets[i].Columns {
			c := &d.Sheets[i].Columns[j]
			if positions[c.Name] == 0 {
				positions[c.Name] = len(positions) + 1
			}
			c.NormalizePresentation(positions[c.Name])
		}
	}
	return d
}

func (c *Column) NormalizePresentation(order int) {
	for _, setting := range []*Presentation{&c.Search, &c.ShowInResults, &c.ShowOnChemicalPage, &c.ShowOnSpeciesPage} {
		if setting.Order == 0 {
			setting.Order = order
		}
	}
}

// Decode rejects misspellings rather than silently discarding editor fields.
func Decode(data []byte) (Document, error) {
	var d Document
	if err := decodeJSON(data, &d); err != nil {
		return d, err
	}
	return d, d.Validate()
}

func decodeJSON(data []byte, target any) error {
	if len(data) > MaxDocumentBytes {
		return fmt.Errorf("metadata exceeds 1 MiB")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return fmt.Errorf("expected one JSON document")
	}
	return nil
}

// DecodeDraft applies the current authoring contract, including unique enabled
// view orders per group. Historical documents retain ties through Decode and
// Validate so existing dataset imports and pinned versions remain usable.
func DecodeDraft(data []byte) (Document, error) {
	type plain Document
	var value plain
	if err := decodeJSON(data, &value); err != nil {
		return Document(value), decodeIssues(data, err)
	}
	d := Document(value)
	issues := &ValidationError{}
	if d.SchemaVersion != 2 {
		issues.add([]any{"schema_version"}, fmt.Errorf("new metadata drafts require schema_version 2"))
	}
	for si, sheet := range d.Sheets {
		orders := map[string]map[int]int{}
		for ci, c := range sheet.Columns {
			for _, view := range []struct {
				name    string
				setting Presentation
			}{{"search", c.Search}, {"show_in_results", c.ShowInResults}, {"show_on_chemical_page", c.ShowOnChemicalPage}, {"show_on_species_page", c.ShowOnSpeciesPage}} {
				setting := view.setting
				if setting.Order < 1 {
					issues.add([]any{"sheets", si, "columns", ci, view.name, "order"}, fmt.Errorf("presentation settings require an order of at least 1"))
				}
				if setting.Apply {
					if orders[view.name] == nil {
						orders[view.name] = map[int]int{}
					}
					if other, exists := orders[view.name][setting.Order]; exists {
						err := fmt.Errorf("sheet %s: %s order %d is shared by columns %s and %s", sheet.Name, view.name, setting.Order, sheet.Columns[other].Name, c.Name)
						issues.add([]any{"sheets", si, "columns", ci, view.name, "order"}, err)
						issues.add([]any{"sheets", si, "columns", other, view.name, "order"}, err)
					}
					if _, exists := orders[view.name][setting.Order]; !exists {
						orders[view.name][setting.Order] = ci
					}
				}
			}
		}
	}
	d.validate(issues)
	return d, issues.err()
}

func identifierError(s string) error {
	if len(s) > 63 {
		return fmt.Errorf("identifier %q is %d bytes long; maximum is 63", s, len(s))
	}
	return identifiers.ValidateIdentifier(s)
}

func safeArgument(s string) bool { return s != "" && !strings.ContainsAny(s, "[]\r\n\t") }

// ResolveJoins compiles v2 shared primary-key names into the explicit edges used
// by the importer. It never changes the saved definition or infers from main's
// optional key, and leaves groups outside the observation graph unjoined.
func (d Document) ResolveJoins() (Document, error) {
	issues := &ValidationError{}
	resolved, _ := d.resolveJoins(issues)
	return resolved, issues.err()
}

func (d Document) resolveJoins(issues *ValidationError) (Document, error) {
	if d.SchemaVersion < 2 {
		return d, nil
	}
	d.Sheets = append([]Sheet(nil), d.Sheets...)
	groups := map[string]int{}
	keys := map[string][]string{}
	for i, s := range d.Sheets {
		d.Sheets[i].Columns = append([]Column(nil), s.Columns...)
		groups[s.Name] = i
		for _, c := range s.Columns {
			if c.PrimaryKey && s.Name != "main" {
				keys[c.Name] = append(keys[c.Name], s.Name)
			}
		}
	}
	seen := map[string]bool{}
	var visit func(string) error
	visit = func(name string) error {
		if seen[name] {
			return nil
		}
		seen[name] = true
		i, exists := groups[name]
		if !exists {
			return nil
		} // Validate reports unknown explicit targets.
		for j := range d.Sheets[i].Columns {
			c := &d.Sheets[i].Columns[j]
			if c.ExternalSheet == "" && !c.PrimaryKey {
				var targets []string
				for _, target := range keys[c.Name] {
					if target != name {
						targets = append(targets, target)
					}
				}
				if len(targets) > 1 {
					issues.add([]any{"sheets", i, "columns", j, "external_sheet"}, fmt.Errorf("ambiguous common column %s.%s matches primary keys in %s; set external_sheet to choose the target group", name, c.Name, strings.Join(targets, ", ")))
				}
				if len(targets) == 1 {
					c.ExternalSheet = targets[0]
				}
			}
			if c.ExternalSheet != "" {
				if err := visit(c.ExternalSheet); err != nil {
					return err
				}
			}
		}
		return nil
	}
	err := visit("main")
	return d, err
}

func (d Document) Validate() error {
	issues := &ValidationError{}
	d.validate(issues)
	return issues.err()
}

func (d Document) validate(issues *ValidationError) {
	if (d.SchemaVersion != 1 && d.SchemaVersion != 2) || !d.Importable || len(d.LegacyMetadata) > 0 {
		for _, field := range []struct {
			name    string
			invalid bool
			message string
		}{{"schema_version", d.SchemaVersion != 1 && d.SchemaVersion != 2, "schema_version must be 1 or 2"}, {"importable", !d.Importable, "importable must be true to publish"}, {"legacy_metadata", len(d.LegacyMetadata) > 0, "legacy_metadata must be empty to publish"}} {
			if field.invalid {
				issues.add([]any{field.name}, fmt.Errorf("%s", field.message))
			}
		}
	}
	var err error
	d, err = d.resolveJoins(issues)
	if err != nil {
		issues.add(nil, err)
	}
	if len(d.Sheets) == 0 || len(d.Sheets) > 64 {
		issues.add([]any{"sheets"}, fmt.Errorf("provide 1 to 64 sheets"))
	}
	sheets := map[string]Sheet{}
	sheetPositions := map[string]int{}
	total := 0
	for si, s := range d.Sheets {
		if err := identifierError(s.Name); err != nil {
			issues.add([]any{"sheets", si, "name"}, fmt.Errorf("sheet name: %w", err))
		}
		if strings.ToLower(s.Name) != s.Name {
			issues.add([]any{"sheets", si, "name"}, fmt.Errorf("sheet name %q must be lowercase", s.Name))
		}
		if _, ok := sheets[strings.ToLower(s.Name)]; ok {
			err := fmt.Errorf("duplicate sheet %q", s.Name)
			issues.add([]any{"sheets", si, "name"}, err)
			issues.add([]any{"sheets", sheetPositions[strings.ToLower(s.Name)], "name"}, err)
		}
		sheets[strings.ToLower(s.Name)] = s
		sheetPositions[strings.ToLower(s.Name)] = si
		if len(s.SourceSheets) == 0 || len(s.SourceSheets) > 64 {
			issues.add([]any{"sheets", si, "source_sheets"}, fmt.Errorf("sheet %s has %d physical source_sheets; provide 1 to 64", s.Name, len(s.SourceSheets)))
		}
		physical := map[string]bool{}
		physicalPositions := map[string]int{}
		for pi, name := range s.SourceSheets {
			var cause string
			switch {
			case strings.TrimSpace(name) == "":
				cause = "is empty or contains only whitespace"
			case len([]rune(name)) > 31:
				cause = fmt.Sprintf("has %d characters; maximum is 31", len([]rune(name)))
			case strings.ContainsAny(name, ":\\/?*[]\r\n"):
				cause = fmt.Sprintf("contains forbidden character %q", name[strings.IndexAny(name, ":\\/?*[]\r\n")])
			}
			if cause != "" {
				issues.add([]any{"sheets", si, "source_sheets", pi}, fmt.Errorf("source sheet %q %s", name, cause))
			}
			if physical[strings.ToLower(name)] {
				err := fmt.Errorf("duplicate source sheet %q (names are case-insensitive)", name)
				issues.add([]any{"sheets", si, "source_sheets", pi}, err)
				issues.add([]any{"sheets", si, "source_sheets", physicalPositions[strings.ToLower(name)]}, err)
			}
			physical[strings.ToLower(name)] = true
			physicalPositions[strings.ToLower(name)] = pi
		}
		if len(s.Columns) == 0 {
			issues.add([]any{"sheets", si, "columns"}, fmt.Errorf("sheet %s has no columns", s.Name))
		}
		total += len(s.Columns)
		if total > 2048 {
			issues.add([]any{"sheets"}, fmt.Errorf("at most 2048 columns are supported"))
		}
		cols := map[string]bool{}
		columnPositions := map[string]int{}
		columnsByName := map[string]Column{}
		keys := 0
		for ci, c := range s.Columns {
			if err := identifierError(c.Name); err != nil {
				issues.add([]any{"sheets", si, "columns", ci, "name"}, fmt.Errorf("column %s.%s: %w", s.Name, c.Name, err))
			}
			if strings.EqualFold(c.Name, "uuid") {
				issues.add([]any{"sheets", si, "columns", ci, "name"}, fmt.Errorf("column name %q is reserved for the generated row identifier", c.Name))
			}
			if cols[strings.ToLower(c.Name)] {
				err := fmt.Errorf("duplicate column %s.%s (names are case-insensitive)", s.Name, c.Name)
				issues.add([]any{"sheets", si, "columns", ci, "name"}, err)
				issues.add([]any{"sheets", si, "columns", columnPositions[strings.ToLower(c.Name)], "name"}, err)
			}
			cols[strings.ToLower(c.Name)] = true
			columnPositions[strings.ToLower(c.Name)] = ci
			columnsByName[c.Name] = c
			if c.DataType != "text" && c.DataType != "set" {
				issues.add([]any{"sheets", si, "columns", ci, "data_type"}, fmt.Errorf("column %s: data_type %q must be text or set", c.Name, c.DataType))
			}
			if c.PrimaryKey {
				keys++
				if c.DataType != "text" {
					issues.add([]any{"sheets", si, "columns", ci, "data_type"}, fmt.Errorf("primary key %s must be text", c.Name))
				}
			}
			if c.ExternalSheet != "" {
				if err := identifierError(c.ExternalSheet); err != nil {
					issues.add([]any{"sheets", si, "columns", ci, "external_sheet"}, fmt.Errorf("external column %s target: %w", c.Name, err))
				}
				if c.DataType != "text" {
					issues.add([]any{"sheets", si, "columns", ci, "data_type"}, fmt.Errorf("external column %s must have text data_type", c.Name))
				}
			}
			domainValid := c.Domain == "" || c.Domain == "chemical" || c.Domain == "species" || c.Domain == "publication"
			if !domainValid {
				issues.add([]any{"sheets", si, "columns", ci, "domain"}, fmt.Errorf("column %s has unknown domain %q; use chemical, species, publication, or empty", c.Name, c.Domain))
			}
			inferred := inferredDomain(s.Name, c.ExternalSheet)
			if domainValid && c.Domain != "" && inferred != "" && c.Domain != inferred {
				issues.add([]any{"sheets", si, "columns", ci, "domain"}, fmt.Errorf("column %s.%s belongs to inferred %s domain", s.Name, c.Name, inferred))
			}
			if d.SchemaVersion >= 2 {
				domain := c.Domain
				if inferred != "" {
					domain = inferred
				}
				if domainValid && c.Classification != nil && domain != "species" {
					issues.add([]any{"sheets", si, "columns", ci, "classification"}, fmt.Errorf("classification is only available for species column %s.%s", s.Name, c.Name))
				}
				if domainValid && c.Smiles && domain != "chemical" {
					issues.add([]any{"sheets", si, "columns", ci, "smiles"}, fmt.Errorf("SMILES is only available for chemical column %s.%s", s.Name, c.Name))
				}
				if domainValid && c.ListName && domain != "chemical" {
					issues.add([]any{"sheets", si, "columns", ci, "list_name"}, fmt.Errorf("list_name is only available for chemical column %s.%s", s.Name, c.Name))
				}
				if c.ExternalSheet == "main" {
					issues.add([]any{"sheets", si, "columns", ci, "external_sheet"}, fmt.Errorf("main is the root sheets group and cannot be a join target"))
				}
			}
			domain := c.Domain
			if inferred != "" {
				domain = inferred
			}
			if domainValid && c.ShowOnChemicalPage.Apply && domain != "chemical" {
				issues.add([]any{"sheets", si, "columns", ci, "show_on_chemical_page", "apply"}, fmt.Errorf("show_on_chemical_page is only available for chemical column %s.%s", s.Name, c.Name))
			}
			if domainValid && c.ShowOnSpeciesPage.Apply && domain != "species" {
				issues.add([]any{"sheets", si, "columns", ci, "show_on_species_page", "apply"}, fmt.Errorf("show_on_species_page is only available for species column %s.%s", s.Name, c.Name))
			}
			if c.Classification != nil && (c.Classification.Level < 0 || c.Classification.Level > 9999 || (c.Classification.Tag != "" && !safeArgument(c.Classification.Tag))) {
				if c.Classification.Level < 0 || c.Classification.Level > 9999 {
					issues.add([]any{"sheets", si, "columns", ci, "classification", "level"}, fmt.Errorf("classification level %d must be between 0 and 9999", c.Classification.Level))
				}
				if c.Classification.Tag != "" && !safeArgument(c.Classification.Tag) {
					issues.add([]any{"sheets", si, "columns", ci, "classification", "tag"}, fmt.Errorf("classification tag %q contains forbidden character %q", c.Classification.Tag, c.Classification.Tag[strings.IndexAny(c.Classification.Tag, "[]\r\n\t")]))
				}
			}
			if c.DataType != "set" && len(c.SetChoices) > 0 {
				issues.add([]any{"sheets", si, "columns", ci, "set_choices"}, fmt.Errorf("set_choices require set data_type"))
			}
			choices := map[string]bool{}
			choicePositions := map[string]int{}
			for vi, choice := range c.SetChoices {
				cause := ""
				switch {
				case choice == "":
					cause = "is empty"
				case strings.ContainsAny(choice, "[]\r\n\t"):
					cause = fmt.Sprintf("contains forbidden character %q", choice[strings.IndexAny(choice, "[]\r\n\t")])
				case strings.IndexFunc(choice, unicode.IsSpace) >= 0:
					cause = "contains whitespace"
				case strings.Contains(choice, "_"):
					cause = "contains an underscore"
				case choice == "<>":
					cause = "is the reserved empty-set marker"
				}
				if cause != "" {
					issues.add([]any{"sheets", si, "columns", ci, "set_choices", vi}, fmt.Errorf("set choice %q %s", choice, cause))
				}
				if choices[choice] {
					err := fmt.Errorf("duplicate set choice %q", choice)
					issues.add([]any{"sheets", si, "columns", ci, "set_choices", vi}, err)
					issues.add([]any{"sheets", si, "columns", ci, "set_choices", choicePositions[choice]}, err)
				}
				choices[choice] = true
				choicePositions[choice] = vi
			}
			for fi, flag := range c.LegacyFlags {
				if err := identifiers.ValidateTypeToken(flag); err != nil {
					issues.add([]any{"sheets", si, "columns", ci, "legacy_flags", fi}, fmt.Errorf("legacy flag: %w", err))
				} else if reservedFlag(flag) {
					issues.add([]any{"sheets", si, "columns", ci, "legacy_flags", fi}, fmt.Errorf("legacy flag %q cannot override structured settings", flag))
				}
			}
			if c.LinkTemplate != "" {
				if err := validateLink(c.LinkTemplate); err != nil {
					issues.add([]any{"sheets", si, "columns", ci, "link_template"}, fmt.Errorf("column %s: %w", c.Name, err))
				}
			}
		}
		if keys > 1 || (s.Name != "main" && keys != 1) {
			err := fmt.Errorf("sheet %s requires exactly one primary key (main may be keyless); found %d", s.Name, keys)
			if keys == 0 {
				issues.add([]any{"sheets", si, "columns"}, err)
			} else {
				for ci, c := range s.Columns {
					if c.PrimaryKey {
						issues.add([]any{"sheets", si, "columns", ci, "primary_key"}, err)
					}
				}
			}
		}
		if s.CountColumn != "" {
			if s.Name != "classification" && s.Name != "structures" {
				issues.add([]any{"sheets", si, "count_column"}, fmt.Errorf("count_column is only available for classification and structures sheets"))
			}
			countColumn, ok := columnsByName[s.CountColumn]
			if !ok {
				issues.add([]any{"sheets", si, "count_column"}, fmt.Errorf("count_column %s.%s does not name a local column (names are case-sensitive)", s.Name, s.CountColumn))
			} else if countColumn.DataType != "text" {
				issues.add([]any{"sheets", si, "count_column"}, fmt.Errorf("count_column %s.%s has data_type %q; text is required", s.Name, s.CountColumn, countColumn.DataType))
			}
		}
		for gi, group := range s.ColumnGroups {
			for ci, name := range group.Columns {
				if _, ok := columnsByName[name]; !ok {
					issues.add([]any{"sheets", si, "column_groups", gi, "columns", ci}, fmt.Errorf("column group %s.%s references unknown local column %s", s.Name, group.Name, name))
				}
			}
		}
		for ci, c := range s.Columns {
			if c.DefaultColumn != "" && (!cols[strings.ToLower(c.DefaultColumn)] || c.DefaultColumn == c.Name) {
				cause := "does not name a column in this sheet"
				if c.DefaultColumn == c.Name {
					cause = "references itself"
				}
				issues.add([]any{"sheets", si, "columns", ci, "default_column"}, fmt.Errorf("default_column %s.%s %s", s.Name, c.DefaultColumn, cause))
			}
		}
		defaults := map[string]string{}
		for _, c := range s.Columns {
			defaults[c.Name] = c.DefaultColumn
		}
		for ci, c := range s.Columns {
			seen := map[string]bool{}
			for name := c.Name; name != ""; name = defaults[name] {
				if seen[name] {
					if name != c.Name || defaults[c.Name] == c.Name {
						break
					}
					issues.add([]any{"sheets", si, "columns", ci, "default_column"}, fmt.Errorf("cyclic defaults at %s.%s", s.Name, name))
					break
				}
				seen[name] = true
				if _, ok := defaults[name]; !ok {
					if defaults[c.Name] != name || !cols[strings.ToLower(name)] {
						break
					}
					issues.add([]any{"sheets", si, "columns", ci, "default_column"}, fmt.Errorf("default column %s must match exact case", name))
					break
				}
			}
		}
	}
	if _, ok := sheets["main"]; !ok {
		issues.add([]any{"sheets"}, fmt.Errorf("main sheet is required"))
	}
	if _, ok := sheets["classification"]; !ok {
		issues.add([]any{"sheets"}, fmt.Errorf("classification sheet is required"))
	}
	for si, s := range d.Sheets {
		for ci, c := range s.Columns {
			if c.ExternalSheet != "" {
				target, ok := sheets[c.ExternalSheet]
				if !ok {
					issues.add([]any{"sheets", si, "columns", ci, "external_sheet"}, fmt.Errorf("unknown external_sheet %s", c.ExternalSheet))
					continue
				}
				found := false
				for _, key := range target.Columns {
					if key.PrimaryKey && key.Name == c.Name {
						found = true
					}
				}
				if !found {
					issues.add([]any{"sheets", si, "columns", ci, "external_sheet"}, fmt.Errorf("external column %s must match the primary column of %s", c.Name, c.ExternalSheet))
				}
			}
		}
	}
	state := map[string]int{}
	var visit func(string) error
	visit = func(name string) error {
		if state[name] == 1 {
			return fmt.Errorf("cyclic external joins at %s", name)
		}
		if state[name] == 2 {
			return nil
		}
		state[name] = 1
		for ci, c := range sheets[name].Columns {
			if c.ExternalSheet != "" {
				if err := visit(c.ExternalSheet); err != nil {
					issues.add([]any{"sheets", sheetIndex(d, name), "columns", ci, "external_sheet"}, err)
				}
			}
		}
		state[name] = 2
		return nil
	}
	for _, sheet := range d.Sheets {
		name := sheet.Name
		if err := visit(name); err != nil {
			issues.add(nil, err)
		}
	}
	// Public metadata collapses joined columns by name. Reject divergent
	// settings before publishing a version which no workbook could import.
	public := map[string]bool{}
	var collect func(string)
	collect = func(name string) {
		if public[name] {
			return
		}
		public[name] = true
		for _, c := range sheets[name].Columns {
			if c.ExternalSheet != "" {
				collect(c.ExternalSheet)
			}
		}
	}
	collect("main")
	columns := map[string]Column{}
	publicPaths := map[string][]any{}
	for si, s := range d.Sheets {
		if !public[s.Name] {
			continue
		}
		for ci, original := range s.Columns {
			c := original
			for _, setting := range []*Presentation{&c.Search, &c.ShowInResults, &c.ShowOnChemicalPage, &c.ShowOnSpeciesPage} {
				if !setting.Apply {
					setting.Order = 0
				}
			}
			c.PrimaryKey = false
			c.ExternalSheet = ""
			c.Label = ""
			c.Example = nil
			if domain := inferredDomain(s.Name, original.ExternalSheet); domain != "" {
				c.Domain = domain
			}
			// keycolumn is inferred by the old importer from primary/join edges.
			c.LegacyFlags = append([]string(nil), c.LegacyFlags...)
			filtered := c.LegacyFlags[:0]
			for _, flag := range c.LegacyFlags {
				if flag != "keycolumn" {
					filtered = append(filtered, flag)
				}
			}
			c.LegacyFlags = filtered
			if len(c.LegacyFlags) == 0 {
				c.LegacyFlags = nil
			}
			sort.Strings(c.LegacyFlags)
			if old, ok := columns[strings.ToLower(c.Name)]; ok && !reflect.DeepEqual(old, c) {
				fields := []string{}
				oldValue, newValue := reflect.ValueOf(old), reflect.ValueOf(c)
				for i := 0; i < oldValue.NumField(); i++ {
					if !reflect.DeepEqual(oldValue.Field(i).Interface(), newValue.Field(i).Interface()) {
						fields = append(fields, strings.Split(oldValue.Type().Field(i).Tag.Get("json"), ",")[0])
					}
				}
				previous := publicPaths[strings.ToLower(c.Name)][1].(int)
				err := fmt.Errorf("joined column %s has conflicting settings (%s) between sheets %s and %s", c.Name, strings.Join(fields, ", "), d.Sheets[previous].Name, s.Name)
				issues.add(publicPaths[strings.ToLower(c.Name)], err)
				issues.add([]any{"sheets", si, "columns", ci}, err)
			}
			columns[strings.ToLower(c.Name)] = c
			publicPaths[strings.ToLower(c.Name)] = []any{"sheets", si, "columns", ci}
		}
	}
	publicColumns := make([]Column, 0, len(columns))
	for _, column := range columns {
		publicColumns = append(publicColumns, column)
	}
	d.resolveGeneratedSearchColumns(publicColumns, issues)
}

// EntityCountColumns returns the configured distinct-value identity for the
// public species and chemical entity groups. Historical definitions omit the
// setting, in which case their existing primary keys remain the identity.
func (d Document) EntityCountColumns() map[string]string {
	keys := map[string]string{}
	for _, sheet := range d.Sheets {
		kind := ""
		switch sheet.Name {
		case "classification":
			kind = "species"
		case "structures":
			kind = "chemical"
		default:
			continue
		}
		key := sheet.CountColumn
		if key == "" {
			for _, column := range sheet.Columns {
				if column.PrimaryKey {
					key = column.Name
					break
				}
			}
		}
		if key != "" {
			keys[kind] = key
		}
	}
	return keys
}

func inferredDomain(sheet, external string) string {
	if strings.HasPrefix(sheet, "structures") || external == "structures" {
		return "chemical"
	}
	if strings.HasPrefix(sheet, "classification") || external == "classification" {
		return "species"
	}
	if sheet == "publication" || sheet == "publications" || external == "publication" || external == "publications" {
		return "publication"
	}
	return ""
}

func reservedFlag(s string) bool {
	switch s {
	case "primary", "search", "invisible", "set", "SMILES", "smiles", "list_name", "chemical", "specie", "publication", "chemical_page", "species_page", "external", "default", "clas", "link":
		return true
	}
	return strings.HasPrefix(s, "table_")
}
func validateLink(s string) error {
	if strings.Count(s, "%s") != 1 {
		return fmt.Errorf("link_template requires one %%s path placeholder")
	}
	if strings.ContainsAny(s, "[]\\") {
		return fmt.Errorf("link_template contains forbidden character %q", s[strings.IndexAny(s, "[]\\")])
	}
	for _, r := range s {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return fmt.Errorf("link_template contains whitespace or control character %q", r)
		}
	}
	u, e := url.Parse(strings.Replace(s, "%s", "value", 1))
	if e != nil {
		return fmt.Errorf("link_template cannot be parsed: %w", e)
	}
	start := 0
	if strings.HasPrefix(s, "https://") {
		start = len("https://") + len(u.Host)
		if u.Hostname() == "" {
			return fmt.Errorf("link_template HTTPS host is empty")
		}
		if u.User != nil {
			return fmt.Errorf("link_template must not contain user credentials")
		}
	} else if !strings.HasPrefix(s, "/") || strings.HasPrefix(s, "//") || u.IsAbs() {
		if strings.HasPrefix(s, "//") {
			return fmt.Errorf("link_template uses a protocol-relative URL; use HTTPS or a root-relative path")
		}
		if u.IsAbs() {
			return fmt.Errorf("link_template uses scheme %q; HTTPS is required", u.Scheme)
		}
		return fmt.Errorf("link_template relative path must start with /")
	}
	end := len(s)
	if i := strings.IndexAny(s[start:], "?#"); i >= 0 {
		end = start + i
	}
	position := strings.Index(s, "%s")
	if position <= start || position+2 > end {
		return fmt.Errorf("link placeholder must be in the path")
	}
	return nil
}

func (c Column) IsChemicalNameList() bool {
	return c.Name == "names" && c.DataType != "set" && c.Domain == "chemical"
}

// DecodeColumn reads the current persisted structured column contract.
func DecodeColumn(raw string) (Column, error) {
	var column Column
	err := json.Unmarshal([]byte(raw), &column)
	return column, err
}

func DecodeColumns(raw []byte) ([]Column, error) {
	var columns []Column
	err := json.Unmarshal(raw, &columns)
	return columns, err
}
