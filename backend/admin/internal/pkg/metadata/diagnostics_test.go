package metadata

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestDraftDiagnosticsAggregateAndRepairIndependentFields(t *testing.T) {
	d := validDocument().NormalizePresentation()
	d.SchemaVersion = 2
	d.Sheets[0].Columns = append(d.Sheets[0].Columns, Column{Name: "bad name", DataType: "text", Domain: "wrong"})
	d = d.NormalizePresentation()
	raw, err := json.Marshal(d)
	require.NoError(t, err)
	_, err = DecodeDraft(raw)
	var diagnostics *ValidationError
	require.ErrorAs(t, err, &diagnostics)
	require.Len(t, diagnostics.Issues, 2)
	require.Equal(t, []any{"sheets", 0, "columns", 1, "name"}, diagnostics.Issues[0].Path)
	require.Equal(t, []any{"sheets", 0, "columns", 1, "domain"}, diagnostics.Issues[1].Path)
	d.Sheets[0].Columns[1].Name = "valid_name"
	raw, _ = json.Marshal(d)
	_, err = DecodeDraft(raw)
	require.ErrorAs(t, err, &diagnostics)
	require.Len(t, diagnostics.Issues, 1)
	d.Sheets[0].Columns[1].Domain = ""
	raw, _ = json.Marshal(d)
	_, err = DecodeDraft(raw)
	require.NoError(t, err)
}

func TestDraftDiagnosticsMarkBothDuplicateNamesAndOrders(t *testing.T) {
	d := validDocument().NormalizePresentation()
	d.SchemaVersion = 2
	d.Sheets[1].Columns = append(d.Sheets[1].Columns, Column{Name: "tags", DataType: "set", Search: Presentation{Apply: true, Order: d.Sheets[1].Columns[1].Search.Order}})
	d = d.NormalizePresentation()
	raw, _ := json.Marshal(d)
	_, err := DecodeDraft(raw)
	var diagnostics *ValidationError
	require.ErrorAs(t, err, &diagnostics)
	for _, index := range []int{1, 2} {
		for _, suffix := range [][]any{{"name"}, {"search", "order"}} {
			path := append([]any{"sheets", 1, "columns", index}, suffix...)
			require.Contains(t, diagnosticPaths(diagnostics.Issues), path)
		}
	}
}

func TestDraftDiagnosticsLocateAllShapeErrors(t *testing.T) {
	_, err := DecodeDraft([]byte(`{"schema_version":"two","sheets":[{"name":3,"columns":[{"search":{"apply":"yes"},"typo":true}]}]}`))
	var diagnostics *ValidationError
	require.ErrorAs(t, err, &diagnostics)
	require.GreaterOrEqual(t, len(diagnostics.Issues), 5)
	paths := [][]any{{"schema_version"}, {"sheets", 0, "name"}, {"sheets", 0, "columns", 0, "search", "apply"}, {"sheets", 0, "columns", 0, "search", "order"}, {"sheets", 0, "columns", 0, "typo"}}
	for _, path := range paths {
		require.Contains(t, diagnosticPaths(diagnostics.Issues), path)
	}
}

func TestDraftDiagnosticsPreserveSemanticErrorsAlongsideShapeErrors(t *testing.T) {
	d := validDocument().NormalizePresentation()
	d.SchemaVersion = 2
	d.Sheets[0].Columns[0].Name = "bad name"
	d.Sheets[0].Name = "bad sheet"
	d.Sheets[0].SourceSheets = nil
	raw, _ := json.Marshal(d)
	raw = []byte(strings.Replace(string(raw), `"name":"bad name"`, `"name":"bad name","label":42`, 1))
	_, err := DecodeDraft(raw)
	var diagnostics *ValidationError
	require.ErrorAs(t, err, &diagnostics)
	for _, path := range [][]any{{"sheets", 0, "columns", 0, "name"}, {"sheets", 0, "name"}, {"sheets", 0, "source_sheets"}} {
		require.Contains(t, diagnosticPaths(diagnostics.Issues), path)
	}
}

func TestDraftDiagnosticsDoNotInventErrorsFromMalformedSheet(t *testing.T) {
	d := validDocument().NormalizePresentation()
	d.SchemaVersion = 2
	d.Sheets[1].Columns[1].Classification = &Classification{Level: 0}
	d.Sheets[1].Columns[1].ShowOnSpeciesPage.Apply = true
	d.Sheets[1].Columns = append(d.Sheets[1].Columns, Column{Name: "genus", DataType: "text", Classification: &Classification{Level: 1}})
	d = d.NormalizePresentation()
	generated := []GeneratedSearchColumn{{Search: Presentation{Apply: true, Order: 1}}}
	d.GeneratedSearchColumns = &generated
	raw, _ := json.Marshal(d)
	_, err := DecodeDraft(raw)
	require.NoError(t, err)
	for _, field := range []string{"name", "columns"} {
		var value map[string]any
		require.NoError(t, json.Unmarshal(raw, &value))
		value["sheets"].([]any)[1].(map[string]any)[field] = 42
		broken, _ := json.Marshal(value)
		_, err := DecodeDraft(broken)
		var diagnostics *ValidationError
		require.ErrorAs(t, err, &diagnostics)
		require.Len(t, diagnostics.Issues, 1)
		require.Equal(t, []any{"sheets", 1, field}, diagnostics.Issues[0].Path)

		value["generated_search_columns"].([]any)[0].(map[string]any)["search"].(map[string]any)["order"] = -1
		broken, _ = json.Marshal(value)
		_, err = DecodeDraft(broken)
		require.ErrorAs(t, err, &diagnostics)
		require.Len(t, diagnostics.Issues, 2)
		require.Equal(t, []any{"generated_search_columns", 0, "search", "order"}, diagnostics.Issues[1].Path)
		if field == "name" {
			column := value["sheets"].([]any)[1].(map[string]any)["columns"].([]any)[1].(map[string]any)
			column["domain"] = "bogus"
			column["classification"] = map[string]any{"level": -1, "tag": "bad\ttag"}
			column["show_on_species_page"].(map[string]any)["order"] = -1
			for _, name := range []any{42, "classification"} {
				value["sheets"].([]any)[1].(map[string]any)["name"] = name
				broken, _ = json.Marshal(value)
				_, err = DecodeDraft(broken)
				require.ErrorAs(t, err, &diagnostics)
				for _, suffix := range [][]any{{"domain"}, {"classification", "level"}, {"classification", "tag"}, {"show_on_species_page", "order"}} {
					require.Contains(t, diagnosticPaths(diagnostics.Issues), append([]any{"sheets", 1, "columns", 1}, suffix...))
					for _, issue := range diagnostics.Issues {
						require.NotContains(t, issue.Message, "is only available for")
					}
				}
			}
		}

	}
}

func diagnosticPaths(issues []ValidationIssue) [][]any {
	paths := make([][]any, 0, len(issues))
	for _, issue := range issues {
		paths = append(paths, issue.Path)
	}
	return paths
}

func TestDraftDiagnosticsNameCauses(t *testing.T) {
	for _, test := range []struct{ name, cause string }{
		{"", "is empty"}, {"common name", "contains a space; use underscores instead"},
		{"1name", "must start with an ASCII letter"}, {"name-", "invalid character '-'"},
		{strings.Repeat("n", 64), "maximum is 63"}, {"uuid", "reserved for the generated row identifier"},
		{"select", "reserved keyword"},
	} {
		t.Run(test.name, func(t *testing.T) {
			d := validDocument().NormalizePresentation()
			d.SchemaVersion = 2
			d.Sheets[1].Columns[1].Name = test.name
			raw, _ := json.Marshal(d)
			_, err := DecodeDraft(raw)
			requireDiagnostic(t, err, []any{"sheets", 1, "columns", 1, "name"}, test.cause)
		})
	}
	d := validDocument().NormalizePresentation()
	d.SchemaVersion = 2
	d.Sheets[1].Columns[1].Label = "Common name"
	raw, _ := json.Marshal(d)
	_, err := DecodeDraft(raw)
	require.NoError(t, err)
}

func TestDraftDiagnosticsSeparateCompoundCauses(t *testing.T) {
	for _, test := range []struct {
		name   string
		change func(*Document)
		path   []any
		cause  string
	}{
		{"physical empty", func(d *Document) { d.Sheets[0].SourceSheets[0] = " " }, []any{"sheets", 0, "source_sheets", 0}, "only whitespace"},
		{"physical length", func(d *Document) { d.Sheets[0].SourceSheets[0] = strings.Repeat("x", 32) }, []any{"sheets", 0, "source_sheets", 0}, "maximum is 31"},
		{"physical character", func(d *Document) { d.Sheets[0].SourceSheets[0] = "bad/name" }, []any{"sheets", 0, "source_sheets", 0}, "forbidden character '/'"},
		{"sheet case", func(d *Document) { d.Sheets[1].Name = "Classification" }, []any{"sheets", 1, "name"}, "must be lowercase"},
		{"classification level", func(d *Document) { d.Sheets[1].Columns[1].Classification = &Classification{Level: -1} }, []any{"sheets", 1, "columns", 1, "classification", "level"}, "between 0 and 9999"},
		{"classification tag", func(d *Document) { d.Sheets[1].Columns[1].Classification = &Classification{Tag: "bad\ttag"} }, []any{"sheets", 1, "columns", 1, "classification", "tag"}, "forbidden character '\\t'"},
		{"count unknown", func(d *Document) { d.Sheets[1].CountColumn = "missing" }, []any{"sheets", 1, "count_column"}, "does not name a local column"},
		{"count set", func(d *Document) { d.Sheets[1].CountColumn = "tags" }, []any{"sheets", 1, "count_column"}, `has data_type "set"`},
		{"default unknown", func(d *Document) { d.Sheets[1].Columns[1].DefaultColumn = "missing" }, []any{"sheets", 1, "columns", 1, "default_column"}, "does not name a column"},
		{"default self", func(d *Document) { d.Sheets[1].Columns[1].DefaultColumn = "tags" }, []any{"sheets", 1, "columns", 1, "default_column"}, "references itself"},
		{"external type", func(d *Document) { d.Sheets[0].Columns[0].DataType = "set" }, []any{"sheets", 0, "columns", 0, "data_type"}, "external column speciesid must have text data_type"},
	} {
		t.Run(test.name, func(t *testing.T) {
			d := validDocument().NormalizePresentation()
			d.SchemaVersion = 2
			test.change(&d)
			raw, _ := json.Marshal(d)
			_, err := DecodeDraft(raw)
			requireDiagnostic(t, err, test.path, test.cause)
		})
	}
}

func TestDraftDiagnosticsDuplicateCausesMarkBothParticipants(t *testing.T) {
	d := validDocument().NormalizePresentation()
	d.SchemaVersion = 2
	d.Sheets[1].SourceSheets = []string{"Species", "species"}
	d.Sheets[1].Columns[1].SetChoices = []string{"value", "value"}
	d.Sheets[1].Columns = append(d.Sheets[1].Columns, d.Sheets[1].Columns[1])
	raw, _ := json.Marshal(d)
	_, err := DecodeDraft(raw)
	for _, i := range []int{0, 1} {
		requireDiagnostic(t, err, []any{"sheets", 1, "source_sheets", i}, "duplicate source sheet")
		requireDiagnostic(t, err, []any{"sheets", 1, "columns", 1, "set_choices", i}, "duplicate set choice")
	}
	for _, i := range []int{1, 2} {
		requireDiagnostic(t, err, []any{"sheets", 1, "columns", i, "name"}, "duplicate column")
	}
}

func requireDiagnostic(t *testing.T, err error, path []any, message string) {
	t.Helper()
	var diagnostics *ValidationError
	require.ErrorAs(t, err, &diagnostics)
	for _, issue := range diagnostics.Issues {
		if reflect.DeepEqual(issue.Path, path) && strings.Contains(issue.Message, message) {
			return
		}
	}
	t.Fatalf("missing diagnostic %v containing %q: %+v", path, message, diagnostics.Issues)
}

func TestGeneratedDiagnosticsSeparateSourcesOrdersAndRanks(t *testing.T) {
	d := validDocument().NormalizePresentation()
	d.SchemaVersion = 2
	generated := []GeneratedSearchColumn{
		{ClassificationTag: "original", Search: Presentation{Apply: true, Order: 0}},
		{ClassificationTag: "default", Search: Presentation{Apply: true, Order: 0}},
	}
	d.GeneratedSearchColumns = &generated
	raw, _ := json.Marshal(d)
	_, err := DecodeDraft(raw)
	for _, i := range []int{0, 1} {
		requireDiagnostic(t, err, []any{"generated_search_columns", i, "classification_tag"}, "unique sources")
		requireDiagnostic(t, err, []any{"generated_search_columns", i, "classification_tag"}, "0 visible species rank 0")
		requireDiagnostic(t, err, []any{"generated_search_columns", i, "search", "order"}, "positive search orders")
		requireDiagnostic(t, err, []any{"generated_search_columns", i, "search", "order"}, "order 0 is shared")
	}
}

func TestChoiceDiagnosticsSeparateInvalidCauses(t *testing.T) {
	for _, test := range []struct{ value, cause string }{
		{"", "is empty"}, {"bad name", "contains whitespace"},
		{"bad_name", "contains an underscore"}, {"bad[tag", "forbidden character '['"},
		{"<>", "reserved empty-set marker"},
	} {
		d := validDocument().NormalizePresentation()
		d.SchemaVersion = 2
		d.Sheets[1].Columns[1].SetChoices = []string{test.value}
		raw, _ := json.Marshal(d)
		_, err := DecodeDraft(raw)
		requireDiagnostic(t, err, []any{"sheets", 1, "columns", 1, "set_choices", 0}, test.cause)
	}
}

func TestJoinedDiagnosticNamesConflictingSettings(t *testing.T) {
	d := validDocument().NormalizePresentation()
	d.SchemaVersion = 2
	d.Sheets[0].Columns[0].Description = "different"
	raw, _ := json.Marshal(d)
	_, err := DecodeDraft(raw)
	for _, path := range [][]any{{"sheets", 0, "columns", 0}, {"sheets", 1, "columns", 0}} {
		requireDiagnostic(t, err, path, "conflicting settings (description) between sheets main and classification")
	}
}
