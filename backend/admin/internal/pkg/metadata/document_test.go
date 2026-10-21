package metadata

import (
	"encoding/json"
	"fmt"
	"github.com/stretchr/testify/require"
	"strings"
	"testing"
)

func validDocument() Document {
	return Document{SchemaVersion: 1, Importable: true, Sheets: []Sheet{
		{Name: "main", SourceSheets: []string{"Observations"}, Columns: []Column{{Name: "speciesid", DataType: "text", ExternalSheet: "classification"}}},
		{Name: "classification", SourceSheets: []string{"Species"}, Columns: []Column{{Name: "speciesid", DataType: "text", PrimaryKey: true}, {Name: "tags", DataType: "set", Search: Presentation{Apply: true}}}},
	}}
}
func TestDocumentRejectsInvalidContracts(t *testing.T) {
	for name, mutate := range map[string]func(*Document){
		"unknown type":     func(d *Document) { d.Sheets[0].Columns[0].DataType = "number" },
		"mixed sheet case": func(d *Document) { d.Sheets[0].Name = "Main" },
		"missing source":   func(d *Document) { d.Sheets[0].SourceSheets = nil },
		"set primary":      func(d *Document) { d.Sheets[1].Columns[0].DataType = "set" },
		"external cycle": func(d *Document) {
			d.Sheets[0].Columns[0].PrimaryKey = true
			d.Sheets[1].Columns[0].ExternalSheet = "main"
		},
		"duplicate case": func(d *Document) {
			d.Sheets[1].Columns = append(d.Sheets[1].Columns, Column{Name: "TAGS", DataType: "text"})
		},
		"join mismatch":                 func(d *Document) { d.Sheets[0].Columns[0].Search.Apply = true },
		"contradictory inferred domain": func(d *Document) { d.Sheets[1].Columns[0].Domain = "chemical" },
		"default cycle": func(d *Document) {
			d.Sheets[1].Columns[0].DefaultColumn = "tags"
			d.Sheets[1].Columns[1].DefaultColumn = "speciesid"
		},
		"unsafe link":    func(d *Document) { d.Sheets[1].Columns[1].LinkTemplate = "https://%s.example.com/path" },
		"override flags": func(d *Document) { d.Sheets[1].Columns[1].LegacyFlags = []string{"primary"} },
	} {
		t.Run(name, func(t *testing.T) { d := validDocument(); mutate(&d); require.Error(t, d.Validate()) })
	}
}

func TestEntityCountColumnsUseConfiguredTextColumnOrPrimaryKey(t *testing.T) {
	d := validDocument()
	d.Sheets = append(d.Sheets, Sheet{Name: "structures", SourceSheets: []string{"Structures"}, Columns: []Column{{Name: "chemical_id", DataType: "text", PrimaryKey: true}, {Name: "canonical_name", DataType: "text"}}})
	require.NoError(t, d.Validate())
	require.Equal(t, map[string]string{"species": "speciesid", "chemical": "chemical_id"}, d.EntityCountColumns())

	d.Sheets[1].CountColumn = "speciesid"
	d.Sheets[2].CountColumn = "canonical_name"
	require.NoError(t, d.Validate())
	require.Equal(t, map[string]string{"species": "speciesid", "chemical": "canonical_name"}, d.EntityCountColumns())
}

func TestEntityCountColumnRejectsNonlocalSetAndUnsupportedGroup(t *testing.T) {
	for name, mutate := range map[string]func(*Document){
		"set":         func(d *Document) { d.Sheets[1].CountColumn = "tags" },
		"unknown":     func(d *Document) { d.Sheets[1].CountColumn = "missing" },
		"other group": func(d *Document) { d.Sheets[0].CountColumn = "speciesid" },
	} {
		t.Run(name, func(t *testing.T) {
			d := validDocument()
			mutate(&d)
			require.Error(t, d.Validate())
		})
	}
}
func TestDocumentRoundTripLegacyModifiers(t *testing.T) {
	for _, legacy := range []string{"", "search table_2 chemical", "primary invisible", "set[alpha beta] search", "set[<>]", "ref[] link[/reference/%s]", "clas[3][powo] table_specie", "external[classification] default[speciesid]", "text keycolumn", "table_chemical list_name", "chemical chemical_page", "specie species_page"} {
		c, err := ColumnFromLegacy([]string{"main", "value", legacy, "description", "Label"})
		require.NoError(t, err)
		again, err := ColumnFromLegacy([]string{"main", "value", c.LegacyType(), "description", "Label"})
		require.NoError(t, err)
		require.Equal(t, c, again)
	}
	d := validDocument()
	rows, err := d.Rows()
	require.NoError(t, err)
	require.Len(t, rows, 5)
	raw, err := json.Marshal(d)
	require.NoError(t, err)
	_, err = Decode(raw)
	require.NoError(t, err)
	_, err = Decode([]byte(strings.Replace(string(raw), `"schema_version":1`, `"schema_version":1,"typo":true`, 1)))
	require.ErrorContains(t, err, "unknown field")
	_, err = Decode(append(raw, []byte(` {}`)...))
	require.Error(t, err)
	_, err = Decode(make([]byte, MaxDocumentBytes+1))
	require.ErrorContains(t, err, "1 MiB")
}

func TestEntityPageFieldsRequireMatchingDomainAndPreserveHiddenChoices(t *testing.T) {
	d := validDocument()
	d.Sheets = append(d.Sheets, Sheet{Name: "structures", SourceSheets: []string{"Structures"}, Columns: []Column{{Name: "chemicalid", DataType: "text", PrimaryKey: true}, {Name: "name", DataType: "text", Domain: "chemical", ShowOnChemicalPage: Presentation{Apply: true}}}})
	require.NoError(t, d.Validate())
	d.Sheets[1].Columns[1].ShowOnChemicalPage.Apply = true
	require.ErrorContains(t, d.Validate(), "show_on_chemical_page")
	d.Sheets[1].Columns[1].ShowOnChemicalPage.Apply = false
	d.Sheets[1].Columns[1].ShowOnSpeciesPage = Presentation{Apply: true, Order: 7}
	d.Sheets[1].Columns[1].Hidden = true
	d.Sheets[2].Columns[1].Hidden = true
	d.Sheets[2].Columns[1].ShowOnChemicalPage.Order = 6
	require.NoError(t, d.Validate(), "hidden overrides visibility without clearing placement choices")
	raw, err := json.Marshal(d)
	require.NoError(t, err)
	var restored Document
	require.NoError(t, json.Unmarshal(raw, &restored))
	require.True(t, restored.Sheets[2].Columns[1].Hidden)
	require.Equal(t, Presentation{Apply: true, Order: 6}, restored.Sheets[2].Columns[1].ShowOnChemicalPage)
	require.Equal(t, Presentation{Apply: true, Order: 7}, restored.Sheets[1].Columns[1].ShowOnSpeciesPage)
	d.Sheets[2].Columns[1].Hidden = false
	for i := 0; i < 7; i++ {
		d.Sheets[2].Columns = append(d.Sheets[2].Columns, Column{Name: fmt.Sprintf("field%d", i), DataType: "text", Domain: "chemical", ShowOnChemicalPage: Presentation{Apply: true}})
	}
	require.NoError(t, d.Validate())
}

func TestSharedKeysResolveWithoutChangingSavedDefinition(t *testing.T) {
	d := validDocument()
	d.SchemaVersion = 2
	d.Sheets[0].Columns[0].ExternalSheet = ""
	example := "Example species"
	d.Sheets[1].Columns[0].Example = &example
	require.NoError(t, d.Validate())
	resolved, err := d.ResolveJoins()
	require.NoError(t, err)
	require.Equal(t, "classification", resolved.Sheets[0].Columns[0].ExternalSheet)
	require.Empty(t, d.Sheets[0].Columns[0].ExternalSheet)
	rows, err := d.Rows()
	require.NoError(t, err)
	require.Contains(t, rows["2"][2], "external[classification]")
	require.NotContains(t, rows["4"][2], example)
	raw, err := json.Marshal(d)
	require.NoError(t, err)
	decoded, err := Decode(raw)
	require.NoError(t, err)
	require.Equal(t, &example, decoded.Sheets[1].Columns[0].Example)
	d.SchemaVersion = 1
	resolved, err = d.ResolveJoins()
	require.NoError(t, err)
	require.Empty(t, resolved.Sheets[0].Columns[0].ExternalSheet, "pinned v1 imports must not acquire new joins")
}

func TestSharedKeysRejectAmbiguityAndAllowExplicitSelection(t *testing.T) {
	d := validDocument()
	d.SchemaVersion = 2
	d.Sheets[0].Columns[0].ExternalSheet = ""
	d.Sheets = append(d.Sheets, Sheet{Name: "alternative", SourceSheets: []string{"Alternative"}, Columns: []Column{{Name: "speciesid", DataType: "text", PrimaryKey: true}}})
	require.ErrorContains(t, d.Validate(), "ambiguous common column")
	d.Sheets[0].Columns[0].ExternalSheet = "classification"
	require.NoError(t, d.Validate())
	resolved, err := d.ResolveJoins()
	require.NoError(t, err)
	require.Empty(t, resolved.Sheets[2].Columns[0].ExternalSheet)
}

func TestV2EntitySemanticsAndRootRules(t *testing.T) {
	for name, mutate := range map[string]func(*Document){
		"duplicate primary": func(d *Document) {
			d.Sheets[1].Columns = append(d.Sheets[1].Columns, Column{Name: "another", DataType: "text", PrimaryKey: true})
		},
		"classification chemical": func(d *Document) {
			d.Sheets[0].Columns = append(d.Sheets[0].Columns, Column{Name: "bad", DataType: "text", Domain: "chemical", Classification: &Classification{Level: 1}})
		},
		"species smiles":    func(d *Document) { d.Sheets[1].Columns[1].Smiles = true },
		"species list name": func(d *Document) { d.Sheets[1].Columns[1].ListName = true },
		"join main": func(d *Document) {
			d.Sheets[0].Columns[0].PrimaryKey = true
			d.Sheets[1].Columns[0].ExternalSheet = "main"
		},
	} {
		t.Run(name, func(t *testing.T) {
			d := validDocument()
			d.SchemaVersion = 2
			mutate(&d)
			require.Error(t, d.Validate())
		})
	}
	d := validDocument()
	d.SchemaVersion = 2
	d.Sheets[0].Columns = append(d.Sheets[0].Columns, Column{Name: "publicationid", DataType: "text"})
	d.Sheets = append(d.Sheets, Sheet{Name: "publications", SourceSheets: []string{"Publications"}, Columns: []Column{{Name: "publicationid", DataType: "text", PrimaryKey: true}, {Name: "title", DataType: "text", Domain: "publication"}}})
	require.NoError(t, d.Validate())
	rows, err := d.Rows()
	require.NoError(t, err)
	for _, row := range rows {
		if row[1] == "publicationid" {
			require.Contains(t, row[2], "publication")
		}
	}
}

func TestExamplesAllowNullButRejectNonStrings(t *testing.T) {
	d := validDocument()
	raw, err := json.Marshal(d)
	require.NoError(t, err)
	for _, value := range []string{`null`, `""`, `"some text"`} {
		_, err = Decode([]byte(strings.Replace(string(raw), `"name":"speciesid"`, `"name":"speciesid","example":`+value, 1)))
		require.NoError(t, err)
	}
	for _, value := range []string{`123`, `[]`, `{}`, `true`} {
		_, err = Decode([]byte(strings.Replace(string(raw), `"name":"speciesid"`, `"name":"speciesid","example":`+value, 1)))
		require.Error(t, err)
	}
}

func TestNewDraftRequiresCurrentSchemaButHistoricalImportsRemainValid(t *testing.T) {
	d := validDocument()
	raw, err := json.Marshal(d)
	require.NoError(t, err)
	_, err = DecodeDraft(raw)
	require.ErrorContains(t, err, "schema_version 2")
	_, err = Decode(raw)
	require.NoError(t, err)
	d.SchemaVersion = 2
	raw, err = json.Marshal(d)
	require.NoError(t, err)
	_, err = DecodeDraft(raw)
	require.NoError(t, err)
}

func TestHistoricalPresentationNormalizesWithoutChangingSourceOrder(t *testing.T) {
	raw := []byte(`{"schema_version":2,"importable":true,"sheets":[{"name":"main","source_sheets":["Main"],"columns":[{"name":"value","data_type":"text","search":true,"show_in_results":true,"result_order":7},{"name":"other","data_type":"text","search":false}]},{"name":"classification","source_sheets":["Species"],"columns":[{"name":"speciesid","data_type":"text","primary_key":true}]}]}`)
	var document Document
	require.NoError(t, json.Unmarshal(raw, &document))
	require.Equal(t, Presentation{Apply: true, Order: 1}, document.Sheets[0].Columns[0].Search)
	require.Equal(t, Presentation{Apply: true, Order: 8}, document.Sheets[0].Columns[0].ShowInResults)
	require.Equal(t, Presentation{Order: 2}, document.Sheets[0].Columns[1].Search)
	require.Equal(t, Presentation{Order: 3}, document.Sheets[1].Columns[0].ShowOnSpeciesPage)
	canonical, err := json.Marshal(document)
	require.NoError(t, err)
	require.NotContains(t, string(canonical), "result_order")
	require.Contains(t, string(canonical), `"search":{"apply":true,"order":1}`)
	_, err = DecodeDraft(raw)
	require.Error(t, err, "new authoring must not accept historical boolean flags")
	decoded, err := DecodeDraft(canonical)
	require.NoError(t, err)
	require.Equal(t, document, decoded)
	var rerun Document
	require.NoError(t, json.Unmarshal(canonical, &rerun))
	require.Equal(t, document, rerun, "read migration must be idempotent")
}

func TestPresentationDraftRequiresCompletePositiveIntegerSettings(t *testing.T) {
	document := validDocument()
	document.SchemaVersion = 2
	document = document.NormalizePresentation()
	document.Sheets[1].Columns[1].Search.Order = 17
	document.Sheets[1].Columns[1].ShowInResults = Presentation{Apply: true, Order: 4}
	raw, err := json.Marshal(document)
	require.NoError(t, err)
	decoded, err := DecodeDraft(raw)
	require.NoError(t, err)
	require.Equal(t, document, decoded)
	for _, setting := range []string{`true`, `null`, `{}`, `{"apply":true}`, `{"order":1}`, `{"apply":true,"order":0}`, `{"apply":false,"order":-1}`, `{"apply":true,"order":1.5}`, `{"apply":true,"order":1,"typo":1}`} {
		t.Run(setting, func(t *testing.T) {
			_, err := DecodeDraft([]byte(strings.Replace(string(raw), `{"apply":true,"order":17}`, setting, 1)))
			require.Error(t, err)
		})
	}
	_, err = DecodeDraft([]byte(strings.Replace(string(raw), `"name":"tags"`, `"name":"tags","result_order":1`, 1)))
	require.ErrorContains(t, err, "unknown field")
}

func TestPresentationDraftOrdersAreUniquePerGroupAndEnabledView(t *testing.T) {
	for _, view := range []string{"search", "show_in_results", "show_on_chemical_page", "show_on_species_page"} {
		t.Run(view, func(t *testing.T) {
			d := validDocument()
			d.SchemaVersion = 2
			d.Sheets = append(d.Sheets, Sheet{Name: "structures", SourceSheets: []string{"Chemicals"}, Columns: []Column{{Name: "chemicalid", DataType: "text", PrimaryKey: true}}})
			group := 1
			if view == "show_on_chemical_page" {
				group = 2
			}
			d.Sheets[group].Columns = append(d.Sheets[group].Columns, Column{Name: "first", DataType: "text"}, Column{Name: "second", DataType: "text", Hidden: true})
			d = d.NormalizePresentation()
			raw, err := json.Marshal(d)
			require.NoError(t, err)
			var draft map[string]any
			require.NoError(t, json.Unmarshal(raw, &draft))
			sheets := draft["sheets"].([]any)
			columns := sheets[group].(map[string]any)["columns"].([]any)
			first := columns[len(columns)-2].(map[string]any)
			second := columns[len(columns)-1].(map[string]any)
			first[view] = map[string]any{"apply": true, "order": 19}
			second[view] = map[string]any{"apply": true, "order": 19}
			decodeDraft := func() error {
				raw, err = json.Marshal(draft)
				require.NoError(t, err)
				_, err = DecodeDraft(raw)
				return err
			}
			require.ErrorContains(t, decodeDraft(), fmt.Sprintf("sheet %s: %s order 19 is shared by columns first and second", d.Sheets[group].Name, view))
			_, err = Decode(raw)
			require.NoError(t, err, "historical runtime reads must retain stable ties, including hidden columns")

			second[view] = map[string]any{"apply": false, "order": 19}
			require.NoError(t, decodeDraft(), "disabled settings may retain the same order")
			second[view] = map[string]any{"apply": true, "order": 20}
			require.NoError(t, decodeDraft(), "correcting the order makes the draft publishable")
		})
	}
}

func TestPresentationDraftAllowsSameOrderAcrossGroupsAndViews(t *testing.T) {
	d := validDocument()
	d.SchemaVersion = 2
	d.Sheets[0].Columns = append(d.Sheets[0].Columns, Column{Name: "note", DataType: "text", Search: Presentation{Apply: true, Order: 19}, ShowInResults: Presentation{Apply: true, Order: 19}})
	d.Sheets[1].Columns[1].Search = Presentation{Apply: true, Order: 19}
	d.Sheets[1].Columns = append(d.Sheets[1].Columns, Column{Name: "species_note", DataType: "text", ShowInResults: Presentation{Apply: true, Order: 19}})
	raw, err := json.Marshal(d)
	require.NoError(t, err)
	_, err = DecodeDraft(raw)
	require.NoError(t, err)
}

func TestHistoricalDuplicateResultOrdersRemainReadable(t *testing.T) {
	raw := []byte(`{"schema_version":2,"importable":true,"sheets":[{"name":"main","source_sheets":["Main"],"columns":[{"name":"first","data_type":"text","show_in_results":true,"result_order":0},{"name":"second","data_type":"text","show_in_results":true,"result_order":0}]},{"name":"classification","source_sheets":["Species"],"columns":[{"name":"speciesid","data_type":"text","primary_key":true}]}]}`)
	d, err := Decode(raw)
	require.NoError(t, err)
	require.Equal(t, Presentation{Apply: true, Order: 1}, d.Sheets[0].Columns[0].ShowInResults)
	require.Equal(t, d.Sheets[0].Columns[0].ShowInResults, d.Sheets[0].Columns[1].ShowInResults)
	canonical, err := json.Marshal(d)
	require.NoError(t, err)
	_, err = DecodeDraft(canonical)
	require.ErrorContains(t, err, "show_in_results order 1 is shared by columns first and second")
}
