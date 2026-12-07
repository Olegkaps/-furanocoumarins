package metadata

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"
)

func applyFixture() Document {
	return (Document{SchemaVersion: 2, Importable: true, Sheets: []Sheet{
		{Name: "main", SourceSheets: []string{"Main"}, Columns: []Column{{Name: "speciesid", DataType: "text"}, {Name: "note", DataType: "text"}}},
		{Name: "classification", SourceSheets: []string{"Species"}, Columns: []Column{{Name: "speciesid", DataType: "text", PrimaryKey: true}, {Name: "genus", DataType: "text", Classification: &Classification{Level: 0}}, {Name: "species", DataType: "text", Classification: &Classification{Level: 1}}}},
	}}).NormalizePresentation()
}

func TestMetadataApplyAllowsStoredValueViewsWithoutReimport(t *testing.T) {
	current := applyFixture()
	raw, err := json.Marshal(current)
	require.NoError(t, err)
	var next Document
	require.NoError(t, json.Unmarshal(raw, &next))
	c := &next.Sheets[0].Columns[1]
	c.Label, c.Description, c.LinkTemplate, c.Hidden = "Notes", "New description", "/notes/%s", true
	c.Search = Presentation{Apply: true, Order: 2}
	c.ShowInResults = Presentation{Apply: true, Order: 1}
	c.FactComment = true
	next.Sheets[1].CountColumn = "genus"
	next.Sheets[1].ColumnGroups = []ColumnGroup{{Name: "taxon", Columns: []string{"genus", "species"}}}
	next.GeneratedSearchColumns = &[]GeneratedSearchColumn{}
	next.Sheets[0].Columns[1].LegacyFlags = []string{}
	next.Sheets[0].Columns[1].SetChoices = []string{}
	require.Empty(t, ApplyIncompatibilities(current, next))
	// The old format has equivalent explicit joins and need not be reimported.
	current.SchemaVersion = 1
	current.Sheets[0].Columns[0].ExternalSheet = "classification"
	require.Empty(t, ApplyIncompatibilities(current, next))
}

func TestMetadataApplyRejectsChangedImportMeaning(t *testing.T) {
	cases := map[string]func(*Document){
		"type":           func(d *Document) { d.Sheets[0].Columns[1].DataType = "set" },
		"default":        func(d *Document) { d.Sheets[0].Columns[1].DefaultColumn = "speciesid" },
		"identity":       func(d *Document) { d.Sheets[1].Columns[0].PrimaryKey = false },
		"classification": func(d *Document) { d.Sheets[1].Columns[1].Classification.Level = 2 },
		"smiles":         func(d *Document) { d.Sheets[0].Columns[1].Smiles = true },
		"new column": func(d *Document) {
			d.Sheets[0].Columns = append(d.Sheets[0].Columns, Column{Name: "new", DataType: "text"})
		},
		"removed column": func(d *Document) { d.Sheets[0].Columns = d.Sheets[0].Columns[:1] },
		"worksheet":      func(d *Document) { d.Sheets[0].SourceSheets = []string{"Other"} },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			current := applyFixture()
			next := applyFixture()
			mutate(&next)
			require.NotEmpty(t, ApplyIncompatibilities(current, next))
		})
	}
	current := applyFixture()
	current.Importable = false
	require.NotEmpty(t, ApplyIncompatibilities(current, applyFixture()))
}

func TestColumnGroupsRoundTripAndLocalReferences(t *testing.T) {
	document := applyFixture()
	document.Sheets[1].ColumnGroups = []ColumnGroup{{Name: "taxon", Columns: []string{"genus", "species"}}}
	raw, err := json.Marshal(document)
	require.NoError(t, err)
	decoded, err := DecodeDraft(raw)
	require.NoError(t, err)
	require.Equal(t, document.Sheets[1].ColumnGroups, decoded.Sheets[1].ColumnGroups)
	document.Sheets[1].ColumnGroups[0].Columns = append(document.Sheets[1].ColumnGroups[0].Columns, "note")
	require.ErrorContains(t, document.Validate(), "unknown local column")
}
