package cassandra

import (
	"admin/internal/pkg/metadata"
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/stretchr/testify/require"
)

func TestCatalogNameCursorRetainsDuplicateTitleIdentity(t *testing.T) {
	page := catalogPage("chemicals", 1, "", "", "id", []map[string]any{
		{"id": "a", catalogSortField: "same"}, {"id": "b", catalogSortField: "same"},
	})
	decoded, err := decodeCatalogCursor(page.NextCursor)
	require.NoError(t, err)
	var values []string
	require.NoError(t, json.Unmarshal([]byte(decoded[1:]), &values))
	require.Equal(t, []string{"same", "a"}, values)
}

func TestCatalogNameSeekBindsTitleAndID(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	query := `SELECT row_to_json(source_row)::text,lower("name") COLLATE "C" FROM (SELECT * FROM catalog WHERE (lower("name") COLLATE "C","id") > ($1 COLLATE "C",$2) ORDER BY lower("name") COLLATE "C" ASC,"id" ASC LIMIT $3) source_row`
	mock.ExpectQuery(regexp.QuoteMeta(query)).WithArgs("o'brien", "a", 3).WillReturnRows(sqlmock.NewRows([]string{"row", "name"}))
	rows, err := catalogNameRows(context.Background(), db, "catalog", `"id"`, `lower("name") COLLATE "C"`, "\x00[\"o'brien\",\"a\"]", "", 2)
	require.NoError(t, err)
	require.NoError(t, rows.Close())
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestCatalogNameExpressionUsesFullSpeciesAndNameBeforeID(t *testing.T) {
	columns := []CatalogColumn{{Column: "id", DataType: "text", PrimaryKey: true}, {Column: "species", DataType: "text", Classification: &metadata.Classification{Level: 0}}, {Column: "genus", DataType: "text", Classification: &metadata.Classification{Level: 1}}, {Column: "names", DataType: "text"}}
	species, err := catalogNameExpression("species", "id", columns)
	require.NoError(t, err)
	require.Contains(t, species, `btrim("genus")`)
	require.Contains(t, species, ` || ' ' || `)
	require.Less(t, strings.Index(species, `"genus"`), strings.Index(species, `"species"`))
	chemical, err := catalogNameExpression("chemicals", "id", columns)
	require.NoError(t, err)
	require.Contains(t, chemical, `split_part("names",'=',1)`)
	require.Contains(t, chemical, `,"id")) COLLATE "C"`)
}

func TestCatalogChemicalNamesPreserveCustomColumnAndLabelSelection(t *testing.T) {
	for _, candidate := range []CatalogColumn{{Column: "chemical_names", DataType: "text"}, {Column: "preferred", Name: "Trivial names", DataType: "text"}} {
		columns := []CatalogColumn{{Column: "id", DataType: "text", PrimaryKey: true}, {Column: "title", DataType: "text"}, candidate}
		expression, err := catalogNameExpression("chemicals", "id", columns)
		require.NoError(t, err)
		require.Contains(t, expression, `split_part("`+candidate.Column+`",'=',1)`)
		require.NotContains(t, expression, `"title"`)
	}
}

func TestCatalogSpeciesNamePrefersOriginalUntaggedClassification(t *testing.T) {
	columns := []CatalogColumn{
		{Column: "accepted_genus", Classification: &metadata.Classification{Level: 1, Tag: "accepted"}},
		{Column: "accepted_species", Classification: &metadata.Classification{Level: 0, Tag: "accepted"}},
		{Column: "original_genus", Classification: &metadata.Classification{Level: 1}},
		{Column: "original_species", Classification: &metadata.Classification{Level: 0}},
	}
	expression, err := catalogNameExpression("species", "id", columns)
	require.NoError(t, err)
	require.Contains(t, expression, `"original_genus"`)
	require.Contains(t, expression, `"original_species"`)
	require.NotContains(t, expression, `"accepted_`)
}
