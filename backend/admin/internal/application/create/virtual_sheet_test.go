package create_test

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"

	appcreate "admin/internal/application/create"
	"admin/internal/pkg/metadata"
)

func TestNewVirtualSheetPositive(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	require.NotNil(t, sheet)
	assert.Empty(t, sheet.RealSheetNames)
	assert.NotNil(t, sheet.Rows)
}

func TestVirtualSheetDefaultChainsAreDeterministicAndRejectCycles(t *testing.T) {
	for range 30 {
		s := appcreate.NewVirtualSheet()
		s.ColumnNames = []string{"first", "second", "third"}
		s.Definitions = []metadata.Column{
			{Name: "first", DataType: "text", DefaultColumn: "second"},
			{Name: "second", DataType: "text", DefaultColumn: "third"},
			{Name: "third", DataType: "text"},
		}
		s.Rows = map[string][]any{"row": {"", "", "value"}}
		require.NoError(t, s.Postprocess())
		require.Equal(t, []any{"value", "value", "value"}, s.Rows["row"])
	}
	s := appcreate.NewVirtualSheet()
	s.ColumnNames = []string{"first", "second"}
	s.Definitions = []metadata.Column{
		{Name: "first", DataType: "text", DefaultColumn: "second"},
		{Name: "second", DataType: "text", DefaultColumn: "first"},
	}
	s.Rows = map[string][]any{"row": {"", ""}}
	require.ErrorContains(t, s.Postprocess(), "cyclic default")
}

func TestVirtualSheetPostprocessPositive(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"name", "tags"}
	sheet.Definitions = []metadata.Column{
		{Name: "name", DataType: "text"},
		{Name: "tags", DataType: "set"},
	}
	sheet.KeyColumn = "name"
	sheet.Rows = map[string][]any{
		"k1": {"alice", "a b"},
	}

	err := sheet.Postprocess()
	require.NoError(t, err)

	assert.Equal(t, []string{"name TEXT", "tags SET<TEXT>"}, sheet.ColumnCassTypes)
	tags, ok := sheet.Rows["k1"][1].(map[string]struct{})
	require.True(t, ok)
	assert.Contains(t, tags, "a")
	assert.Contains(t, tags, "b")
}

func TestVirtualSheetPostprocessUsesExplicitSetDataType(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"id", "offset", "sunset_id"}
	sheet.Definitions = []metadata.Column{
		{Name: "id", DataType: "text", PrimaryKey: true},
		{Name: "offset", DataType: "text"},
		{Name: "sunset_id", DataType: "text", ExternalSheet: "sunset"},
	}
	sheet.KeyColumn = "id"
	sheet.Rows = map[string][]any{
		"1": {"1", "keep spaces", "sunset-1"},
	}

	require.NoError(t, sheet.Postprocess())
	assert.Equal(t, []string{"id TEXT", "offset TEXT", "sunset_id TEXT"}, sheet.ColumnCassTypes)
	assert.Equal(t, "keep spaces", sheet.Rows["1"][1], "text content stays scalar")
	assert.Equal(t, "sunset-1", sheet.Rows["1"][2], "external keys stay scalar")
	assert.Equal(t, []string{"", "", "sunset"}, sheet.ArrangeOfExternals)
}

func TestVirtualSheetPostprocessSupportsStructuredScientificModifiers(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"id", "family", "source_link", "aliases"}
	sheet.Definitions = []metadata.Column{
		{Name: "id", DataType: "text", PrimaryKey: true},
		{Name: "family", DataType: "text", Classification: &metadata.Classification{Level: 1, Tag: "gbif"}},
		{Name: "source_link", DataType: "text", LinkTemplate: "/articles/%s"},
		{Name: "aliases", DataType: "set", Domain: "chemical", Search: metadata.Presentation{Apply: true}},
	}
	sheet.KeyColumn = "id"
	sheet.Rows = map[string][]any{
		"1": {"1", "Rutaceae", "ref-real", "Bergapten Psoralen"},
	}

	require.NoError(t, sheet.Postprocess())
	assert.Equal(t, []string{"id TEXT", "family TEXT", "source_link TEXT", "aliases SET<TEXT>"}, sheet.ColumnCassTypes)
	aliases, ok := sheet.Rows["1"][3].(map[string]struct{})
	require.True(t, ok)
	assert.Equal(t, map[string]struct{}{"Bergapten": {}, "Psoralen": {}}, aliases)
}

func TestVirtualSheetPostprocessNegativeMissingExternal(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"name", "ref"}
	sheet.Definitions = []metadata.Column{
		{Name: "name", DataType: "text", PrimaryKey: true},
		{Name: "ref", DataType: "text", ExternalSheet: "other"},
	}
	sheet.KeyColumn = "name"
	sheet.Rows = map[string][]any{
		"k1": {"alice", ""},
	}

	err := sheet.Postprocess()
	require.Error(t, err)
	assert.Contains(t, err.Error(), "missing external key")
}

func TestVirtualSheetPostprocessNegativeBadDefaultColumn(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"name", "alias"}
	sheet.Definitions = []metadata.Column{
		{Name: "name", DataType: "text"},
		{Name: "alias", DataType: "text", DefaultColumn: "missing"},
	}
	sheet.KeyColumn = "name"
	sheet.Rows = map[string][]any{
		"k1": {"alice", ""},
	}

	err := sheet.Postprocess()
	require.Error(t, err)
	assert.Contains(t, err.Error(), "cannot find default column")
}

func TestVirtualSheetReadFilePositive(t *testing.T) {
	f := excelize.NewFile()
	require.NoError(t, f.SetSheetRow("Sheet1", "A1", &[]any{"id", "val"}))
	require.NoError(t, f.SetSheetRow("Sheet1", "A2", &[]any{"1", "x"}))

	sheet := appcreate.NewVirtualSheet()
	sheet.RealSheetNames = []string{"Sheet1"}
	sheet.ColumnNames = []string{"id", "val"}
	sheet.KeyColumn = "id"

	err := sheet.ReadFile(f)
	require.NoError(t, err)
	assert.Equal(t, []any{"1", "x"}, sheet.Rows["1"])
}

func TestVirtualSheetPostprocessIdempotentPositive(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"name"}
	sheet.Definitions = []metadata.Column{
		{Name: "name", DataType: "text"},
	}
	sheet.KeyColumn = "name"
	sheet.Rows = map[string][]any{"k1": {"alice"}}

	require.NoError(t, sheet.Postprocess())
	require.NoError(t, sheet.Postprocess())
}

func TestVirtualSheetPostprocessDefaultColumnPositive(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"name", "alias"}
	sheet.Definitions = []metadata.Column{
		{Name: "name", DataType: "text"},
		{Name: "alias", DataType: "text", DefaultColumn: "name"},
	}
	sheet.KeyColumn = "name"
	sheet.Rows = map[string][]any{
		"k1": {"alice", ""},
	}

	err := sheet.Postprocess()
	require.NoError(t, err)
	assert.Equal(t, "alice", sheet.Rows["k1"][1])
}

func TestVirtualSheetPostprocessDefaultsAlternateClassificationToOriginalRank(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"species_original", "genus_original", "species_accepted", "genus_accepted", "family_accepted"}
	sheet.Definitions = []metadata.Column{
		{Name: "species_original", DataType: "text", Classification: &metadata.Classification{Level: 0}},
		{Name: "genus_original", DataType: "text", Classification: &metadata.Classification{Level: 1, Tag: "original"}},
		{Name: "species_accepted", DataType: "text", Classification: &metadata.Classification{Level: 0, Tag: "powo"}},
		{Name: "genus_accepted", DataType: "text", Classification: &metadata.Classification{Level: 1, Tag: "powo"}},
		{Name: "family_accepted", DataType: "text", Classification: &metadata.Classification{Level: 4, Tag: "powo"}},
	}
	sheet.Rows = map[string][]any{
		"defaulted": {"monnieri", "Cnidium", "\t", "  ", ""},
		"explicit":  {"monnieri", "Cnidium", "officinale", "Ligusticum", "Apiaceae"},
	}

	require.NoError(t, sheet.Postprocess())
	assert.Equal(t, []any{"monnieri", "Cnidium", "monnieri", "Cnidium", " "}, sheet.Rows["defaulted"])
	assert.Equal(t, []any{"monnieri", "Cnidium", "officinale", "Ligusticum", "Apiaceae"}, sheet.Rows["explicit"])
}

func TestVirtualSheetPostprocessDoesNotGuessAmbiguousOriginalClassification(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"species_original", "species_default", "species_accepted"}
	sheet.Definitions = []metadata.Column{
		{Name: "species_original", DataType: "text", Classification: &metadata.Classification{Level: 0}},
		{Name: "species_default", DataType: "text", Classification: &metadata.Classification{Level: 0, Tag: "default"}},
		{Name: "species_accepted", DataType: "text", Classification: &metadata.Classification{Level: 0, Tag: "powo"}},
	}
	sheet.Rows = map[string][]any{"row": {"one", "two", ""}}

	require.NoError(t, sheet.Postprocess())
	assert.Equal(t, " ", sheet.Rows["row"][2])
}

func TestVirtualSheetPostprocessKeepsExplicitDefaultOnOriginalClassification(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"species_original", "species_accepted"}
	sheet.Definitions = []metadata.Column{
		{Name: "species_original", DataType: "text", DefaultColumn: "species_accepted", Classification: &metadata.Classification{Level: 0}},
		{Name: "species_accepted", DataType: "text", Classification: &metadata.Classification{Level: 0, Tag: "powo"}},
	}
	sheet.Rows = map[string][]any{"row": {"", "officinale"}}

	require.NoError(t, sheet.Postprocess())
	assert.Equal(t, []any{"officinale", "officinale"}, sheet.Rows["row"])
}

func TestVirtualSheetPostprocessKeepsClassificationFallbackDefaultChain(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"canonical_species", "species_original", "species_accepted"}
	sheet.Definitions = []metadata.Column{
		{Name: "canonical_species", DataType: "text"},
		{Name: "species_original", DataType: "text", DefaultColumn: "canonical_species", Classification: &metadata.Classification{Level: 0}},
		{Name: "species_accepted", DataType: "text", Classification: &metadata.Classification{Level: 0, Tag: "powo"}},
	}
	sheet.Rows = map[string][]any{"row": {"monnieri", "", ""}}

	require.NoError(t, sheet.Postprocess())
	assert.Equal(t, []any{"monnieri", "monnieri", "monnieri"}, sheet.Rows["row"])
}

func TestVirtualSheetPostprocessEmptyTextBecomesSpace(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"name", "note"}
	sheet.Definitions = []metadata.Column{
		{Name: "name", DataType: "text"},
		{Name: "note", DataType: "text"},
	}
	sheet.KeyColumn = "name"
	sheet.Rows = map[string][]any{
		"k1": {"alice", ""},
	}

	err := sheet.Postprocess()
	require.NoError(t, err)
	assert.Equal(t, " ", sheet.Rows["k1"][1])
}

func TestVirtualSheetPostprocessExternalArrangePositive(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"id", "ref"}
	sheet.Definitions = []metadata.Column{
		{Name: "id", DataType: "text", PrimaryKey: true},
		{Name: "ref", DataType: "text", ExternalSheet: "classification"},
	}
	sheet.KeyColumn = "id"
	sheet.Rows = map[string][]any{
		"1": {"1", "c1"},
	}

	err := sheet.Postprocess()
	require.NoError(t, err)
	assert.Equal(t, []string{"", "classification"}, sheet.ArrangeOfExternals)
}

func TestVirtualSheetPostprocessMalformedValuesReturnErrorsWithoutPanic(t *testing.T) {
	for _, sheet := range []*appcreate.VirtualSheet{
		{ColumnNames: []string{"id", "tags"}, Definitions: []metadata.Column{{Name: "id", DataType: "text", PrimaryKey: true}, {Name: "tags", DataType: "set"}}, KeyColumn: "id", Rows: map[string][]any{"1": {"1", 42}}},
		{ColumnNames: []string{"id", "name"}, Definitions: []metadata.Column{{Name: "id", DataType: "text", PrimaryKey: true}, {Name: "name", DataType: "text"}}, KeyColumn: "id", Rows: map[string][]any{"1": {"1"}}},
	} {
		require.NotPanics(t, func() {
			require.Error(t, sheet.Postprocess())
		})
	}
}
