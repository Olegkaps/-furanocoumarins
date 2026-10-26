package create

import (
	"admin/internal/application/create/excel"
	"admin/internal/infrastructure/persistence/cassandra"
	"admin/internal/pkg/metadata"
	"admin/settings"
	"fmt"
	"slices"
	"strings"

	"github.com/xuri/excelize/v2"
)

type VirtualSheet struct {
	ArrangeOfExternals []string // shows how to join data from different sheets
	RealSheetNames     []string
	ColumnNames        []string
	Definitions        []metadata.Column
	ColumnCassTypes    []string // types to use in Cassandra
	KeyColumn          string
	Rows               map[string][]any
	is_postprocessed   bool
}

func NewVirtualSheet() *VirtualSheet {
	return &VirtualSheet{Rows: make(map[string][]any)}
}

func (v_sheet *VirtualSheet) ReadFile(file *excelize.File) error {
	rows, err := excel.ReadXLSXToMapMerged(file, v_sheet.RealSheetNames, v_sheet.ColumnNames, v_sheet.KeyColumn)
	v_sheet.Rows = map[string][]any(rows)
	return err
}

func split_set(r rune) bool {
	return slices.Contains(settings.CassandraCollectionSeparators, r)
}

func (v_sheet *VirtualSheet) Postprocess() error {
	if v_sheet.is_postprocessed {
		return nil
	}
	error_messages := []string{}

	if len(v_sheet.ColumnNames) != len(v_sheet.Definitions) {
		return fmt.Errorf("column names/types length mismatch")
	}
	defaultSources := make(map[int]int)
	externalNames := make([]string, len(v_sheet.ColumnNames))
	parsedTypes := v_sheet.Definitions

	for i := range v_sheet.ColumnNames {
		if err := cassandra.ValidateIdentifier(v_sheet.ColumnNames[i]); err != nil {
			return err
		}
		parsedType := parsedTypes[i]
		externalNames[i] = parsedType.ExternalSheet
		default_col, hasDefault := parsedType.DefaultColumn, parsedType.DefaultColumn != ""
		if !hasDefault {
			continue
		}
		default_ind := excel.FindColumnIndex(v_sheet.ColumnNames, default_col)
		if default_ind == -1 {
			error_messages = append(error_messages, fmt.Sprintf(
				"bad type '%s', cannot find default column '%s'",
				v_sheet.ColumnNames[i], default_col,
			))
			continue
		}

		defaultSources[i] = default_ind
	}
	// Alternate classification sources inherit the unique original value at the
	// same rank. The public taxonomy UI already uses this fallback when a source
	// omits a rank; materialize it here so search, counts, and persisted source
	// rows all observe the same taxonomy. Explicit defaults remain authoritative.
	for column, parsedType := range parsedTypes {
		if parsedType.Classification == nil || parsedType.DefaultColumn != "" || isOriginalClassificationTag(parsedType.Classification.Tag) {
			continue
		}
		original := -1
		for candidate, candidateType := range parsedTypes {
			if candidateType.Classification != nil && candidateType.Classification.Level == parsedType.Classification.Level && isOriginalClassificationTag(candidateType.Classification.Tag) {
				if original != -1 {
					original = -1
					break
				}
				original = candidate
			}
		}
		if original != -1 {
			dependency := original
			for steps := 0; steps <= len(defaultSources) && dependency != column; steps++ {
				next, ok := defaultSources[dependency]
				if !ok {
					break
				}
				dependency = next
			}
			if dependency == column {
				continue
			}
			defaultSources[column] = original
		}
	}
	// Resolve defaults in dependency order, including chains, independent of Go
	// map iteration order. Cycles are invalid in both JSON and legacy workbooks.
	defaultOrder := []int{}
	defaultState := make(map[int]int)
	var visitDefault func(int) error
	visitDefault = func(column int) error {
		if defaultState[column] == 1 {
			return fmt.Errorf("cyclic default columns at %s", v_sheet.ColumnNames[column])
		}
		if defaultState[column] == 2 {
			return nil
		}
		defaultState[column] = 1
		if source, ok := defaultSources[column]; ok {
			if err := visitDefault(source); err != nil {
				return err
			}
			defaultOrder = append(defaultOrder, column)
		}
		defaultState[column] = 2
		return nil
	}
	for column := range v_sheet.ColumnNames {
		if err := visitDefault(column); err != nil {
			return err
		}
	}

	for key, row := range v_sheet.Rows {
		if len(row) != len(v_sheet.ColumnNames) {
			error_messages = append(error_messages, fmt.Sprintf("row with primary key %q has %d values, want %d", key, len(row), len(v_sheet.ColumnNames)))
			continue
		}
		// default cols
		for _, column := range defaultOrder {
			if isBlankImportValue(row[column]) {
				row[column] = row[defaultSources[column]]
			}
		}

		// type checks
		for j, item := range row {
			if externalNames[j] != "" && item == "" {
				error_messages = append(error_messages, fmt.Sprintf(
					"missing external key in row with primary key '%s' for column '%s'",
					key, v_sheet.ColumnNames[j],
				))
				continue
			}

			if parsedTypes[j].DataType == "set" {
				text, ok := item.(string)
				if !ok {
					error_messages = append(error_messages, fmt.Sprintf("non-text value in row %q column %q", key, v_sheet.ColumnNames[j]))
					continue
				}
				set_values := make(map[string]struct{})
				for _, val := range strings.FieldsFunc(text, split_set) {
					set_values[val] = struct{}{}
				}
				v_sheet.Rows[key][j] = set_values
			} else { // default
				if item == "" {
					v_sheet.Rows[key][j] = " "
				}
			}
		}
	}

	if len(error_messages) > 0 {
		return fmt.Errorf("errors in sheet with primary key '%s':\n%s",
			v_sheet.KeyColumn,
			strings.Join(error_messages, "\n"),
		)
	}

	v_sheet.ColumnCassTypes = make([]string, len(v_sheet.ColumnNames))
	for i := range v_sheet.ColumnNames {
		col_name := v_sheet.ColumnNames[i]
		if parsedTypes[i].DataType == "set" {
			v_sheet.ColumnCassTypes[i] = col_name + " SET<TEXT>"
		} else { // default
			v_sheet.ColumnCassTypes[i] = col_name + " TEXT"
		}
	}

	v_sheet.ArrangeOfExternals = externalNames

	v_sheet.is_postprocessed = true
	return nil
}

func isOriginalClassificationTag(tag string) bool {
	return tag == "" || tag == "default" || tag == "original"
}

func isBlankImportValue(value any) bool {
	text, ok := value.(string)
	return ok && strings.TrimSpace(text) == ""
}
