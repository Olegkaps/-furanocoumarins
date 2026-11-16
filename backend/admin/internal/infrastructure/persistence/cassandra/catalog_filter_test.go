package cassandra

import (
	"bytes"
	"context"
	"log"
	"regexp"
	"testing"

	"admin/internal/autocomplete"
	"github.com/DATA-DOG/go-sqlmock"
	"github.com/stretchr/testify/require"
)

func TestCatalogIndexStreamsUnjoinedSourceAndRetrievesOnlyPageHits(t *testing.T) {
	var progress bytes.Buffer
	previousLog := log.Writer()
	log.SetOutput(&progress)
	defer log.SetOutput(previousLog)
	ctx := context.Background()
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	store := NewPostgresStore(db)
	index, err := autocomplete.New(ctx, nil, nil)
	require.NoError(t, err)
	defer index.Close()
	physical := SourceTableName("chemdb.data", "structures")
	mock.ExpectQuery(`SELECT to_regclass`).WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectQuery(`SELECT physical_table,entity_kind,primary_column,columns_json`).WillReturnRows(sqlmock.NewRows([]string{"physical", "kind", "primary", "columns"}).AddRow(physical, "chemicals", "id", `[{"name":"id","data_type":"text","primary_key":true},{"name":"names","data_type":"text"}]`))
	mock.ExpectQuery(`SELECT v.document FROM chemdb.tables`).WithArgs("chemdb.data").WillReturnRows(sqlmock.NewRows([]string{"document"}))
	mock.ExpectQuery(`SELECT "id",lower.* FROM ` + regexp.QuoteMeta(mustPGTable(t, physical))).WillReturnRows(sqlmock.NewRows([]string{"id", "name", "values"}).AddRow("unjoined-2", "psoralen", `{"names":"Psoralen=Alias"}`).AddRow("unjoined-1", "psoralen", `{"names":"Psoralen=Alias"}`).AddRow("other", "bergapten", `{"names":"Bergapten"}`))
	require.NoError(t, store.buildCatalogAutocomplete(ctx, index, "chemdb.data"))
	require.Contains(t, progress.String(), "catalog index start kind=chemicals total=unknown")
	require.Contains(t, progress.String(), "successful=3 failed=0 skipped=0 total=unknown")
	require.Contains(t, progress.String(), "remaining=unknown error=<nil>")
	entries, total, err := index.SearchCatalog(ctx, "chemicals", "PSORLEN", "", "", 1)
	require.NoError(t, err)
	require.EqualValues(t, 2, total)
	require.Equal(t, "unjoined-1", entries[0].ID)
	mock.ExpectQuery(`SELECT row_to_json.*WHERE "id"=ANY\(\$1\)`).WithArgs(sqlmock.AnyArg()).WillReturnRows(sqlmock.NewRows([]string{"row"}).AddRow(`{"id":"unjoined-1","names":"Psoralen=Alias"}`))
	items, err := store.catalogHitRows(ctx, &sourceCatalog{physical: physical, primary: "id"}, entries)
	require.NoError(t, err)
	require.Equal(t, "unjoined-1", items[0]["id"])
	require.Equal(t, "psoralen", items[0][catalogSortField])
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestFilteredPageAndCountUseSameAliasQueryAndReturnProvenance(t *testing.T) {
	ctx := context.Background()
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	store := NewPostgresStore(db)
	index, err := autocomplete.New(ctx, nil, nil)
	require.NoError(t, err)
	defer index.Close()
	entries := []autocomplete.CatalogEntry{
		{ID: "a", Name: "psoralen", Values: map[string]string{"v0_0": "Psoralen", "v0_1": "Ficusin"}},
		{ID: "b", Name: "psoralen", Values: map[string]string{"v0_0": "Psoralen", "v0_1": "Ficusin"}},
	}
	require.NoError(t, index.BuildCatalog(ctx, "chemicals", func(write func([]autocomplete.CatalogEntry) error) error { return write(entries) }))
	store.autocompleteIndex, store.autocompleteKey = index, "dataset:0:0"
	table := &Table{TableData: "chemdb.data"}
	physical := SourceTableName(table.TableData, "structures")
	expectCatalog := func() {
		mock.ExpectQuery(`SELECT to_regclass`).WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
		mock.ExpectQuery(`SELECT physical_table,entity_kind,primary_column,columns_json`).WillReturnRows(sqlmock.NewRows([]string{"physical", "kind", "primary", "columns", "order"}).AddRow(physical, "chemicals", "id", `[{"name":"id","data_type":"text","primary_key":true},{"name":"names","data_type":"text","label":"Chemical names"}]`, "name_v1"))
	}
	expectCatalog()
	expectAutocompleteVersion(mock, "dataset:0:0")
	mock.ExpectQuery(`SELECT row_to_json.*WHERE "id"=ANY`).WithArgs(sqlmock.AnyArg()).WillReturnRows(sqlmock.NewRows([]string{"row"}).AddRow(`{"id":"b","names":"Psoralen=Ficusin"}`).AddRow(`{"id":"a","names":"Psoralen=Ficusin"}`))
	expectAutocompleteVersion(mock, "dataset:0:0")
	page, err := store.filteredCatalogPage(ctx, table, "chemicals", "ficus", "", "", 1)
	require.NoError(t, err)
	require.Equal(t, "a", page.Items[0]["id"])
	require.NotEmpty(t, page.NextCursor)
	require.Equal(t, []CatalogMatch{{Value: "Ficusin", Column: "names", Label: "Chemical names"}}, page.Matches["a"])
	require.NotContains(t, page.Matches, "b", "extra navigation hit is not returned as a match")
	expectCatalog()
	expectAutocompleteVersion(mock, "dataset:0:0")
	expectAutocompleteVersion(mock, "dataset:0:0")
	count, err := store.filteredCatalogCount(ctx, table, "chemicals", "ficus", 1)
	require.NoError(t, err)
	require.EqualValues(t, 2, count.Total)
	require.EqualValues(t, 2, count.PageCount)
	require.NoError(t, mock.ExpectationsWereMet())
}
