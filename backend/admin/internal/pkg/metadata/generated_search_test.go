package metadata

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"
)

func generatedDocument() Document {
	d := validDocument()
	d.SchemaVersion = 2
	d.Sheets[1].Columns = append(d.Sheets[1].Columns,
		Column{Name: "species", DataType: "text", Classification: &Classification{Level: 0}},
		Column{Name: "genus", DataType: "text", Classification: &Classification{Level: 1, Tag: "original"}},
		Column{Name: "accepted_species", DataType: "text", Classification: &Classification{Level: 0, Tag: "powo"}},
		Column{Name: "accepted_genus", DataType: "set", Classification: &Classification{Level: 1, Tag: "powo"}},
	)
	configured := []GeneratedSearchColumn{{ClassificationTag: "default", Search: Presentation{Apply: true, Order: 1}}, {ClassificationTag: "powo", Label: "Accepted names", Search: Presentation{Apply: true, Order: 2}}}
	d.GeneratedSearchColumns = &configured
	return d.NormalizePresentation()
}

func TestGeneratedSearchColumnsRoundTripIndependentOfPhysicalSearch(t *testing.T) {
	d := generatedDocument()
	raw, err := json.Marshal(d)
	require.NoError(t, err)
	decoded, err := DecodeDraft(raw)
	require.NoError(t, err)
	resolved, err := decoded.ResolveGeneratedSearchColumns(decoded.Sheets[1].Columns)
	require.NoError(t, err)
	require.Len(t, resolved, 2)
	require.Equal(t, "__classification_name_", resolved[0].Column)
	require.Equal(t, "species", resolved[0].SpeciesColumn)
	require.Equal(t, "genus", resolved[0].GenusColumn)
	require.Equal(t, "__classification_name_706f776f", resolved[1].Column)
	require.Equal(t, "Accepted names", resolved[1].ShowName)
	require.False(t, decoded.Sheets[1].Columns[2].Search.Apply)

	for _, explicit := range []bool{false, true} {
		d.GeneratedSearchColumns = nil
		if explicit {
			empty := []GeneratedSearchColumn{}
			d.GeneratedSearchColumns = &empty
		}
		raw, err = json.Marshal(d)
		require.NoError(t, err)
		decoded, err = Decode(raw)
		require.NoError(t, err)
		require.Equal(t, explicit, decoded.GeneratedSearchColumns != nil, "an explicit disable must survive immutable JSON storage")
	}
}

func TestGeneratedSearchRejectsUnresolvableSourcesAndConflictingControls(t *testing.T) {
	for name, change := range map[string]func(*Document){
		"hidden genus": func(d *Document) { d.Sheets[1].Columns[3].Hidden = true },
		"missing rank": func(d *Document) { d.Sheets[1].Columns[2].Classification.Level = 2 },
		"ambiguous rank": func(d *Document) {
			d.Sheets[1].Columns = append(d.Sheets[1].Columns, Column{Name: "other_species", DataType: "text", Classification: &Classification{Level: 0}})
		},
		"duplicate source alias":  func(d *Document) { (*d.GeneratedSearchColumns)[1].ClassificationTag = "original" },
		"duplicate enabled order": func(d *Document) { (*d.GeneratedSearchColumns)[1].Search.Order = 1 },
		"zero order":              func(d *Document) { (*d.GeneratedSearchColumns)[1].Search.Order = 0 },
	} {
		t.Run(name, func(t *testing.T) {
			d := generatedDocument()
			change(&d)
			require.Error(t, d.Validate())
		})
	}
	d := generatedDocument()
	(*d.GeneratedSearchColumns)[0].Search.Apply = false
	d.Sheets[1].Columns[3].Hidden = true
	require.NoError(t, d.Validate(), "a disabled definition may retain its settings while the source changes")
}
