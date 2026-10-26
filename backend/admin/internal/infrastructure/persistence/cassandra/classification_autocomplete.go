package cassandra

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"

	"admin/internal/autocomplete"
	"admin/internal/pkg/metadata"
)

const classificationAutocompleteColumn = "__classification_name"

// Pair ranks only within the same classification system. Ambiguous searchable
// ranks are omitted rather than combining unrelated source columns.
func classificationAutocompletePairs(metas []autocomplete.Suggestion) [][2]autocomplete.Suggestion {
	groups := map[string][2][]autocomplete.Suggestion{}
	for _, m := range metas {
		if m.Column == classificationAutocompleteColumn {
			return nil
		}
		if m.Hidden || !m.Search.Apply || m.Classification == nil || m.Classification.Level < 0 || m.Classification.Level > 1 {
			continue
		}
		tag := metadata.ClassificationTag(m.Classification.Tag)
		ranks := groups[tag]
		ranks[m.Classification.Level] = append(ranks[m.Classification.Level], m)
		groups[tag] = ranks
	}
	tags := make([]string, 0, len(groups))
	for tag := range groups {
		tags = append(tags, tag)
	}
	sort.Strings(tags)
	var pairs [][2]autocomplete.Suggestion
	for _, tag := range tags {
		ranks := groups[tag]
		if len(ranks[0]) == 1 && len(ranks[1]) == 1 {
			pairs = append(pairs, [2]autocomplete.Suggestion{ranks[0][0], ranks[1][0]})
		}
	}
	return pairs
}

func classificationAutocompleteEntries(ctx context.Context, tx *sql.Tx, dataName string, metas []autocomplete.Suggestion, remaining int, document metadata.Document) ([]autocomplete.Entry, []string, error) {
	type generatedPair struct {
		pair             [2]autocomplete.Suggestion
		column, showName string
	}
	pairs := []generatedPair{}
	columns := []string{}
	if document.GeneratedSearchColumns == nil {
		for _, pair := range classificationAutocompletePairs(metas) {
			showName := "genus + species"
			if tag := metadata.ClassificationTag(pair[0].Classification.Tag); tag != "" {
				showName += " (" + tag + ")"
			}
			pairs = append(pairs, generatedPair{pair, classificationAutocompleteColumn, showName})
		}
		if len(pairs) > 0 {
			columns = append(columns, classificationAutocompleteColumn)
		}
	} else {
		physical := []metadata.Column{}
		byName := map[string]autocomplete.Suggestion{}
		definitions := presentationColumns(document, "")
		for _, m := range metas {
			c, found := definitions[m.Column]
			if !found {
				c = metadata.Column{Name: m.Column, DataType: m.DataType, Search: m.Search, Hidden: m.Hidden, Classification: m.Classification}
			}
			physical = append(physical, c)
			byName[m.Column] = m
		}
		resolved, err := document.ResolveGeneratedSearchColumns(physical)
		if err != nil {
			return nil, nil, err
		}
		for _, column := range resolved {
			pairs = append(pairs, generatedPair{[2]autocomplete.Suggestion{byName[column.SpeciesColumn], byName[column.GenusColumn]}, column.Column, column.ShowName})
			columns = append(columns, column.Column)
		}
	}
	entries := []autocomplete.Entry{}
	seen := map[string]bool{}
	add := func(value string, pair generatedPair, conditions []autocomplete.Condition) error {
		if len(value) > 16384 {
			return fmt.Errorf("autocomplete value exceeds 16 KiB")
		}
		key, _ := json.Marshal(conditions)
		identity := pair.column + string(key)
		if seen[identity] {
			return nil
		}
		seen[identity] = true
		entries = append(entries, autocomplete.Entry{Suggestion: autocomplete.Suggestion{Column: pair.column, ShowName: pair.showName, DataType: "text", Search: metadata.Presentation{Apply: true, Order: 1}, Domain: "species", Group: "species", Value: value, Conditions: conditions}})
		if len(entries) > remaining {
			return fmt.Errorf("autocomplete exceeds one million distinct values")
		}
		return nil
	}
	for _, configured := range pairs {
		pair := configured.pair
		species, err := pgColumn(pair[0].Column)
		if err != nil {
			return nil, nil, err
		}
		genus, err := pgColumn(pair[1].Column)
		if err != nil {
			return nil, nil, err
		}
		// Expand sets within an observation, never between independent rank lists.
		members := func(col string) string {
			return `jsonb_array_elements_text(CASE WHEN jsonb_typeof(to_jsonb(` + col + `))='array' THEN to_jsonb(` + col + `) ELSE jsonb_build_array(` + col + `) END)`
		}
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT species.value,genus.value FROM `+dataName+` LEFT JOIN LATERAL `+members(species)+` species(value) ON true CROSS JOIN LATERAL `+members(genus)+` genus(value) WHERE genus.value IS NOT NULL AND genus.value <> '' ORDER BY 1,2`)
		if err != nil {
			return nil, nil, err
		}
		for rows.Next() {
			var rawSpecies sql.NullString
			var rawGenus string
			if err = rows.Scan(&rawSpecies, &rawGenus); err != nil {
				break
			}
			g := strings.TrimSpace(rawGenus)
			s := strings.TrimSpace(rawSpecies.String)
			if g == "" || s == "" || strings.EqualFold(s, g) {
				continue
			}
			genusCondition := autocomplete.Condition{Column: pair[1].Column, DataType: pair[1].DataType, Value: rawGenus}
			label := s
			if !strings.HasPrefix(strings.ToLower(s), strings.ToLower(g)+" ") {
				label = g + " " + s
			}
			if err = add(label, configured, []autocomplete.Condition{{Column: pair[0].Column, DataType: pair[0].DataType, Value: rawSpecies.String}, genusCondition}); err != nil {
				break
			}
		}
		if err == nil {
			err = rows.Err()
		}
		err = errors.Join(err, rows.Close())
		if err != nil {
			return nil, nil, err
		}
	}
	return entries, columns, nil
}
