package cassandra

import (
	"context"
	"testing"

	"admin/internal/autocomplete"
	"admin/internal/chemistry"
	"admin/internal/pkg/metadata"
	"github.com/DATA-DOG/go-sqlmock"
	"github.com/stretchr/testify/require"
)

func TestCatalogVariantsPreserveAliasesAndClassificationProvenance(t *testing.T) {
	chemical := []CatalogColumn{{Column: "names", Name: "Chemical names", DataType: "text"}, {Column: "smiles", Smiles: true}}
	variants := catalogVariants("chemicals", "id", chemical, map[string]any{"names": "Psoralen=Ficusin=Ficusin=Name, with comma", "smiles": "Forbidden"})
	require.Len(t, variants, 3)
	require.Equal(t, "Name, with comma", variants["v0_2"].Value)
	custom := []CatalogColumn{{Column: "synonyms", Name: "Synonyms", DataType: "text", ListName: true}}
	aliases := catalogVariants("chemicals", "id", custom, map[string]any{"synonyms": "Ficusin=Psoralen"})
	require.Len(t, aliases, 2)
	require.Equal(t, CatalogMatch{Value: "Ficusin", Column: "synonyms", Label: "Synonyms"}, aliases["v0_0"])
	require.Equal(t, "Psoralen", aliases["v0_1"].Value)

	species := []CatalogColumn{
		{Column: "s", Name: "Original species", Classification: &metadata.Classification{Level: 0}},
		{Column: "g", Name: "Original genus", Classification: &metadata.Classification{Level: 1}},
		{Column: "ps", Name: "POWO species", Classification: &metadata.Classification{Level: 0, Tag: "POWO"}},
		{Column: "pg", Name: "POWO genus", Classification: &metadata.Classification{Level: 1, Tag: "POWO"}},
		{Column: "family", Name: "Family", Classification: &metadata.Classification{Level: 2, Tag: "POWO"}},
	}
	variants = catalogVariants("species", "id", species, map[string]any{"s": "archangelica", "g": "Angelica", "ps": "Angelica officinalis", "pg": "Angelica", "family": "Apiaceae"})
	require.Len(t, variants, 7)
	require.Equal(t, CatalogMatch{Value: "Angelica archangelica", Column: "g+s", Label: "Original genus + Original species"}, variants["f0_0_0"])
	require.Equal(t, "Angelica officinalis", variants["f2_0_0"].Value)
	require.Equal(t, "POWO", variants["f2_0_0"].Tag)
	require.Equal(t, 2, *variants["v4_0"].Rank)
}

func TestCatalogFilterRejectsSameDatasetWithChangedMetadataPin(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	store := NewPostgresStore(db)
	pin := int64(1)
	expectAutocompleteVersion(mock, "dataset:2:0")
	called := false
	_, err = store.withAutocompleteDataset(context.Background(), nil, "chemdb.data", func(context.Context, *autocomplete.Index) ([]autocomplete.Suggestion, error) {
		called = true
		return nil, nil
	}, &pin)
	require.ErrorIs(t, err, chemistry.ErrBusy)
	require.False(t, called)
	require.NoError(t, mock.ExpectationsWereMet())
}
