//go:build integration

package cassandra

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"admin/internal/pkg/metadata"
	"github.com/lib/pq"
	"github.com/stretchr/testify/require"
)

func TestMetadataStorageMigrationRollbackCancellationAndRerun(t *testing.T) {
	if os.Getenv("TEST_POSTGRES_DSN") == "" {
		t.Skip("requires explicit disposable TEST_POSTGRES_DSN")
	}
	db := postgresIntegrationDB(t)
	store := NewPostgresStore(db)
	ctx := context.Background()
	require.NoError(t, store.EnsureActivationSchema(ctx))
	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	stamp := time.Now().Add(-time.Hour).UTC().Truncate(time.Millisecond)
	table := Table{Timestamp: stamp, Name: "metadata-storage-test", Version: "v2", TableMeta: "chemdb.meta_" + suffix, TableData: "chemdb.data_" + suffix, TableSpecies: "chemdb.species_" + suffix}
	catalog := SourceCatalogName(table.TableData)
	metaName := mustPGTable(t, table.TableMeta)
	catalogName := mustPGTable(t, catalog)
	functionName := pq.QuoteIdentifier("chemdb") + "." + pq.QuoteIdentifier("block_metadata_"+suffix)
	var versions []int64
	t.Cleanup(func() {
		_, _ = db.Exec(`DROP FUNCTION IF EXISTS ` + functionName + `() CASCADE`)
		_, err := db.Exec(`DELETE FROM chemdb.tables WHERE created_at=$1`, stamp)
		require.NoError(t, err)
		for _, name := range []string{catalog, table.TableMeta, table.TableData, table.TableSpecies} {
			_, err := db.Exec(`DROP TABLE IF EXISTS ` + mustPGTable(t, name))
			require.NoError(t, err)
		}
		for _, version := range versions {
			_, err := db.Exec(`DELETE FROM chemdb.metadata_versions WHERE version=$1`, version)
			require.NoError(t, err)
		}
	})
	legacyDocument := `{"schema_version":1,"importable":true,"sheets":[{"name":"main","source_sheets":["Observations"],"columns":[{"name":"speciesid","data_type":"text","external_sheet":"classification","search":true}]},{"name":"classification","source_sheets":["Taxa"],"columns":[{"name":"speciesid","data_type":"text","primary_key":true,"search":true},{"name":"species","data_type":"text","classification":{"level":0},"show_in_results":true,"result_order":0}]}]}`
	var version int64
	require.NoError(t, db.QueryRow(`INSERT INTO chemdb.metadata_versions(document,created_by,provenance,published) VALUES($1,'original-editor','original-provenance',true) RETURNING version`, legacyDocument).Scan(&version))
	versions = append(versions, version)
	table.MetadataVersion = &version
	applied, err := store.pgReserveTable(&table)
	require.NoError(t, err)
	require.True(t, applied)
	_, err = db.Exec(`UPDATE chemdb.tables SET metadata_storage_version=0,is_ok=true WHERE created_at=$1`, stamp)
	require.NoError(t, err)
	// Version-1 metadata had no show_name column. Migration adds the current
	// schema without changing any scientific table or registered identity.
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableMeta, []string{"column TEXT", "type TEXT", "description TEXT"}, []string{"column"}, [][]any{{"speciesid", "external[classification] keycolumn specie search", "ID"}, {"species", "clas[0] table_0", nil}}))
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableData, []string{"id TEXT", "value TEXT"}, []string{"id"}, [][]any{{"row", "unchanged observation"}}))
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableSpecies, []string{"speciesid TEXT", "species TEXT"}, []string{"speciesid"}, [][]any{{"sp-1", "unchanged source"}}))
	legacyColumns := `[["classification","speciesid","primary search","","Species ID"],["classification","species","clas[0] table_0","","Species"]]`
	require.NoError(t, store.pgCreateAndBatchInsert(catalog, []string{"virtual_name TEXT", "physical_table TEXT", "entity_kind TEXT", "primary_column TEXT", "source_sheet_names SET<TEXT>", "columns_json TEXT", "provenance TEXT"}, []string{"virtual_name"}, [][]any{{"classification", table.TableSpecies, "species", "speciesid", []string{"Taxa"}, legacyColumns, "historical-source"}}))
	var originalDocument string
	require.NoError(t, db.QueryRow(`SELECT document::text FROM chemdb.metadata_versions WHERE version=$1`, version).Scan(&originalDocument))
	assertUnmigrated := func() {
		t.Helper()
		var raw, column string
		var marker int
		require.NoError(t, db.QueryRow(`SELECT document::text,metadata_storage_version FROM chemdb.metadata_versions WHERE version=$1`, version).Scan(&raw, &marker))
		require.Equal(t, originalDocument, raw)
		require.Zero(t, marker)
		require.NoError(t, db.QueryRow(`SELECT type FROM `+metaName+` WHERE "column"='speciesid'`).Scan(&column))
		require.Equal(t, "external[classification] keycolumn specie search", column)
		require.NoError(t, db.QueryRow(`SELECT metadata_storage_version FROM chemdb.tables WHERE created_at=$1`, stamp).Scan(&marker))
		require.Zero(t, marker)
	}
	_, err = db.Exec(`CREATE FUNCTION ` + functionName + `() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_ARGV[0]='fail' THEN RAISE EXCEPTION 'test conversion failure'; END IF; PERFORM pg_sleep(1); RETURN NEW; END $$`)
	require.NoError(t, err)
	setTrigger := func(mode string) {
		t.Helper()
		_, err := db.Exec(`CREATE TRIGGER stop_conversion BEFORE UPDATE ON ` + catalogName + ` FOR EACH ROW EXECUTE FUNCTION ` + functionName + `('` + mode + `')`)
		require.NoError(t, err)
	}
	dropTrigger := func() {
		t.Helper()
		_, err := db.Exec(`DROP TRIGGER stop_conversion ON ` + catalogName)
		require.NoError(t, err)
	}
	setTrigger("fail")
	require.ErrorContains(t, store.BackfillMetadata(ctx), "test conversion failure")
	assertUnmigrated()
	dropTrigger()
	setTrigger("cancel")
	cancelled, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
	require.Error(t, store.BackfillMetadata(cancelled))
	require.ErrorIs(t, cancelled.Err(), context.DeadlineExceeded)
	cancel()
	assertUnmigrated()
	dropTrigger()
	// Archived definitions may retain unsupported historical ranks, but a
	// structurally corrupt catalog must still roll the entire conversion back.
	_, err = db.Exec(`UPDATE chemdb.metadata_versions SET document=jsonb_set(document,'{importable}','false') WHERE version=$1`, version)
	require.NoError(t, err)
	_, err = db.Exec(`UPDATE ` + catalogName + ` SET columns_json='[1]'`)
	require.NoError(t, err)
	require.Error(t, store.BackfillMetadata(ctx))
	var archivedRaw string
	var archivedMarker int
	require.NoError(t, db.QueryRow(`SELECT document::text,metadata_storage_version FROM chemdb.metadata_versions WHERE version=$1`, version).Scan(&archivedRaw, &archivedMarker))
	require.Contains(t, archivedRaw, `"search": true`)
	require.Zero(t, archivedMarker)
	_, err = db.Exec(`UPDATE chemdb.metadata_versions SET document=$1 WHERE version=$2`, originalDocument, version)
	require.NoError(t, err)
	_, err = db.Exec(`UPDATE `+catalogName+` SET columns_json=$1`, legacyColumns)
	require.NoError(t, err)
	assertUnmigrated()
	// Existing optional label/description columns may contain NULL as well as
	// being absent from the older schema.
	_, err = db.Exec(`ALTER TABLE ` + metaName + ` ADD COLUMN show_name TEXT`)
	require.NoError(t, err)
	require.NoError(t, store.BackfillMetadata(ctx))
	var currentDocument, currentColumns, storedColumn string
	var marker int
	require.NoError(t, db.QueryRow(`SELECT document::text,metadata_storage_version FROM chemdb.metadata_versions WHERE version=$1`, version).Scan(&currentDocument, &marker))
	require.Equal(t, 1, marker)
	var document metadata.Document
	require.NoError(t, json.Unmarshal([]byte(currentDocument), &document))
	require.Equal(t, 1, document.SchemaVersion)
	require.Equal(t, metadata.Presentation{Apply: true, Order: 1}, document.Sheets[1].Columns[1].ShowInResults)
	require.NoError(t, db.QueryRow(`SELECT columns_json FROM `+catalogName).Scan(&currentColumns))
	columns, err := metadata.DecodeColumns([]byte(currentColumns))
	require.NoError(t, err)
	require.Equal(t, "Species ID", columns[0].Label)
	require.True(t, columns[0].PrimaryKey)
	require.NoError(t, db.QueryRow(`SELECT type FROM `+metaName+` WHERE "column"='speciesid'`).Scan(&storedColumn))
	column, err := metadata.DecodeColumn(storedColumn)
	require.NoError(t, err)
	require.True(t, column.PrimaryKey)
	require.Equal(t, "species", column.Domain)
	loadedColumns, err := store.pgGetColumnMeta(nil, &table)
	require.NoError(t, err)
	require.Len(t, loadedColumns, 2)
	var pin int64
	var tableVersion, creator, provenance, scientific string
	var published bool
	require.NoError(t, db.QueryRow(`SELECT metadata_version,version,metadata_storage_version FROM chemdb.tables WHERE created_at=$1`, stamp).Scan(&pin, &tableVersion, &marker))
	require.Equal(t, version, pin)
	require.Equal(t, "v2", tableVersion)
	require.Equal(t, 1, marker)
	require.NoError(t, db.QueryRow(`SELECT created_by,provenance,published FROM chemdb.metadata_versions WHERE version=$1`, version).Scan(&creator, &provenance, &published))
	require.Equal(t, "original-editor", creator)
	require.Equal(t, "original-provenance", provenance)
	require.True(t, published)
	require.NoError(t, db.QueryRow(`SELECT value FROM `+mustPGTable(t, table.TableData)).Scan(&scientific))
	require.Equal(t, "unchanged observation", scientific)
	require.NoError(t, db.QueryRow(`SELECT species FROM `+mustPGTable(t, table.TableSpecies)).Scan(&scientific))
	require.Equal(t, "unchanged source", scientific)
	// A successful migration is skipped even when rewriting that artifact would
	// now fail. An interrupted run above left no such marker and was retryable.
	setTrigger("fail")
	require.NoError(t, store.BackfillMetadata(ctx))
	// A historical version copied into an already initialized target starts at
	// storage version zero and is converted on the next startup/cutover pass.
	var copiedVersion int64
	require.NoError(t, db.QueryRow(`INSERT INTO chemdb.metadata_versions(document,created_by,provenance,published) VALUES($1,'copy','offline-cutover',false) RETURNING version`, legacyDocument).Scan(&copiedVersion))
	versions = append(versions, copiedVersion)
	require.NoError(t, store.BackfillMetadata(ctx))
	require.NoError(t, db.QueryRow(`SELECT metadata_storage_version FROM chemdb.metadata_versions WHERE version=$1`, copiedVersion).Scan(&marker))
	require.Equal(t, 1, marker)
	var rerunDocument, rerunColumns string
	require.NoError(t, db.QueryRow(`SELECT document::text FROM chemdb.metadata_versions WHERE version=$1`, version).Scan(&rerunDocument))
	require.NoError(t, db.QueryRow(`SELECT columns_json FROM `+catalogName).Scan(&rerunColumns))
	require.Equal(t, currentDocument, rerunDocument)
	require.Equal(t, currentColumns, rerunColumns)
}

func TestMetadataStorageMigrationSanitizesArchivedPinnedRank(t *testing.T) {
	if os.Getenv("TEST_POSTGRES_DSN") == "" {
		t.Skip("requires explicit disposable TEST_POSTGRES_DSN")
	}
	db := postgresIntegrationDB(t)
	store := NewPostgresStore(db)
	ctx := context.Background()
	require.NoError(t, store.EnsureActivationSchema(ctx))
	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	table := Table{Timestamp: time.Now().Add(-2 * time.Hour).UTC().Truncate(time.Millisecond), Name: "archived-rank-test", Version: "v2", TableMeta: "chemdb.meta_" + suffix, TableData: "chemdb.data_" + suffix, TableSpecies: "chemdb.species_" + suffix}
	var version int64
	t.Cleanup(func() {
		_, err := db.Exec(`DELETE FROM chemdb.tables WHERE created_at=$1`, table.Timestamp)
		require.NoError(t, err)
		_, err = db.Exec(`DROP TABLE IF EXISTS ` + mustPGTable(t, table.TableMeta))
		require.NoError(t, err)
		_, err = db.Exec(`DELETE FROM chemdb.metadata_versions WHERE version=$1`, version)
		require.NoError(t, err)
	})
	rawArchive := `{"schema_version":1,"importable":false,"legacy_metadata":[["classification","species","clas[-1] search","","Species"]],"sheets":[{"name":"classification","source_sheets":["Taxa"],"columns":[{"name":"speciesid","data_type":"text","primary_key":true},{"name":"species","data_type":"text","search":true,"classification":{"level":-1}}]},{"name":"main","source_sheets":["Observations"],"columns":[{"name":"speciesid","data_type":"text","external_sheet":"classification"}]}]}`
	require.NoError(t, db.QueryRow(`INSERT INTO chemdb.metadata_versions(document,created_by,provenance,published) VALUES($1,'migration','archived-rank',false) RETURNING version`, rawArchive).Scan(&version))
	table.MetadataVersion = &version
	applied, err := store.pgReserveTable(&table)
	require.NoError(t, err)
	require.True(t, applied)
	_, err = db.Exec(`UPDATE chemdb.tables SET metadata_storage_version=0 WHERE created_at=$1`, table.Timestamp)
	require.NoError(t, err)
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableMeta, []string{"column TEXT", "type TEXT", "description TEXT", "show_name TEXT"}, []string{"column"}, [][]any{{"species", "clas[-1] search", "", "Species"}}))
	require.NoError(t, store.BackfillMetadata(ctx))
	document, err := store.DatasetMetadata(ctx, &table)
	require.NoError(t, err)
	require.False(t, document.Importable)
	require.Nil(t, document.Sheets[0].Columns[1].Classification)
	require.Equal(t, "clas[-1] search", document.LegacyMetadata[0][2])
	stored, err := store.pgGetColumnMeta(nil, &table)
	require.NoError(t, err)
	columns, err := toDomainColumnMeta(stored, document)
	require.NoError(t, err)
	require.Len(t, columns, 1)
	require.Nil(t, columns[0].Classification)
	require.True(t, columns[0].Search.Apply)
	require.NoError(t, store.BackfillMetadata(ctx))
	var pin int64
	var marker int
	require.NoError(t, db.QueryRow(`SELECT metadata_version,metadata_storage_version FROM chemdb.tables WHERE created_at=$1`, table.Timestamp).Scan(&pin, &marker))
	require.Equal(t, version, pin)
	require.Equal(t, 1, marker)
}
