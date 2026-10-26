//go:build integration

package create_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"testing"
	"time"

	appcreate "admin/internal/application/create"
	"admin/internal/infrastructure/logging"
	"admin/internal/infrastructure/persistence/cassandra"
	"admin/internal/pkg/metadata"
	"github.com/stretchr/testify/require"
)

func TestStructuredMetadataImportPostgresRuntime(t *testing.T) {
	if os.Getenv("TEST_POSTGRES_DSN") == "" {
		t.Skip("requires explicit disposable TEST_POSTGRES_DSN")
	}
	db, err := sql.Open("postgres", os.Getenv("TEST_POSTGRES_DSN"))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	store := cassandra.NewPostgresStore(db)
	t.Cleanup(func() { require.NoError(t, store.CloseAutocomplete()) })
	ctx := context.Background()
	require.NoError(t, store.EnsureActivationSchema(ctx))
	file := fullImportWorkbook(t)
	defer file.Close()
	require.NoError(t, file.SetSheetRow("main", "A1", &[]any{"cid", "raw_tags", "tags"}))
	require.NoError(t, file.SetSheetRow("main", "A2", &[]any{"1", "alpha beta alpha", ""}))
	require.NoError(t, file.SetSheetRow("classification", "A1", &[]any{"cid", "species", "genus"}))
	require.NoError(t, file.SetSheetRow("classification", "A2", &[]any{"1", "archangelica", "Angelica"}))
	document := (metadata.Document{SchemaVersion: 2, Importable: true, Sheets: []metadata.Sheet{
		{Name: "classification", SourceSheets: []string{"classification"}, Columns: []metadata.Column{
			{Name: "cid", DataType: "text", PrimaryKey: true},
			{Name: "species", DataType: "text", Search: metadata.Presentation{Apply: true}, Classification: &metadata.Classification{Level: 0}},
			{Name: "genus", DataType: "text", Search: metadata.Presentation{Apply: true}, Classification: &metadata.Classification{Level: 1}},
		}},
		{Name: "main", SourceSheets: []string{"main"}, Columns: []metadata.Column{
			{Name: "cid", DataType: "text"},
			{Name: "raw_tags", DataType: "text"},
			{Name: "tags", DataType: "set", DefaultColumn: "raw_tags", Search: metadata.Presentation{Apply: true}},
		}},
	}}).NormalizePresentation()
	var base int64
	latest, err := store.LatestMetadata(ctx)
	if err == nil {
		base = latest.Version
	} else {
		require.ErrorIs(t, err, sql.ErrNoRows)
	}
	version, err := store.SaveMetadata(ctx, base, document, "structured-import-test")
	require.NoError(t, err)
	var imported []time.Time
	var previous sql.NullTime
	err = db.QueryRow(`SELECT created_at FROM chemdb.tables WHERE is_active`).Scan(&previous)
	require.True(t, err == nil || err == sql.ErrNoRows)
	t.Cleanup(func() {
		_, err := db.Exec(`UPDATE chemdb.tables SET is_active=COALESCE(created_at=$1,false)`, previous)
		require.NoError(t, err)
		for _, stamp := range imported {
			_, err := db.Exec(`DELETE FROM chemdb.structure_index_versions WHERE owner=$1`, stamp)
			require.NoError(t, err)
			aged := stamp.Add(-10 * time.Minute)
			_, err = db.Exec(`UPDATE chemdb.tables SET created_at=$1 WHERE created_at=$2`, aged, stamp)
			require.NoError(t, err)
			require.NoError(t, store.DeleteTable(nil, aged))
		}
		_, err = db.Exec(`DELETE FROM chemdb.metadata_versions WHERE version=$1`, version.Version)
		require.NoError(t, err)
	})
	for range 2 {
		name := "structured-import-" + time.Now().Format("150405.000000000")
		_, err = appcreate.ImportTableWithMetadata(store, file, document, version.Version, name, logging.Nop{})
		require.NoError(t, err)
		tables, err := store.GetAllTables()
		require.NoError(t, err)
		var importedTable *cassandra.Table
		for _, table := range tables {
			if table.Name == name {
				importedTable = table
				imported = append(imported, table.Timestamp)
			}
		}
		require.NotNil(t, importedTable)
		require.True(t, importedTable.IsOk)
		require.NoError(t, store.ActivateTable(importedTable.Timestamp))
		reader := cassandra.NewSearchReader(store)
		public, err := reader.FetchMetadata(nil)
		require.NoError(t, err)
		wire, err := json.Marshal(public)
		require.NoError(t, err)
		require.NotContains(t, string(wire), `"type":`)
		rows, err := reader.FetchSearchData(nil, public.TableVersion, "tags CONTAINS 'alpha'", "genus,tags")
		require.NoError(t, err)
		require.Len(t, rows, 1)
		require.Equal(t, "Angelica", rows[0]["genus"])
		catalog, err := store.GetCatalogPage(ctx, "species", "", "", 20)
		require.NoError(t, err)
		require.Len(t, catalog.Items, 1)
		require.Equal(t, "cid", catalog.PrimaryColumn)
		require.True(t, catalog.Columns[0].PrimaryKey)
		suggestions, err := store.Autocomplete(ctx, "Angelica archangelica", nil, 20, true)
		require.Eventually(t, func() bool {
			suggestions, err = store.Autocomplete(ctx, "Angelica archangelica", nil, 20, true)
			return err == nil
		}, 3*time.Second, 10*time.Millisecond)
		require.NoError(t, err)
		require.NotEmpty(t, suggestions)
		require.Len(t, suggestions[0].Conditions, 2)
		require.Equal(t, "text", suggestions[0].Conditions[0].DataType)
	}
}
