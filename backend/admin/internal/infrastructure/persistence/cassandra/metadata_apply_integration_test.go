//go:build integration

package cassandra

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"admin/internal/chemistry"
	"admin/internal/pkg/metadata"
	"github.com/lib/pq"
	"github.com/stretchr/testify/require"
)

func TestMetadataApplyIntegrationPublicationPinRuntimeAndRollback(t *testing.T) {
	db := postgresIntegrationDB(t)
	ctx := context.Background()
	store, replica := NewPostgresStore(db), NewPostgresStore(db)
	require.NoError(t, store.EnsureActivationSchema(ctx))
	stamp := time.Now().UTC().Truncate(time.Microsecond)
	suffix := stamp.Format("2006_01_02T15_04_05_") + fmt.Sprint(stamp.UnixMicro())
	table := &Table{Timestamp: stamp, Name: "metadata apply", Version: "v2.0", TableData: "chemdb.apply_data_" + suffix, TableMeta: "chemdb.apply_meta_" + suffix, TableSpecies: "chemdb.apply_species_" + suffix}
	doc := (metadata.Document{SchemaVersion: 2, Importable: true, Sheets: []metadata.Sheet{
		{Name: "main", SourceSheets: []string{"Main"}, Columns: []metadata.Column{{Name: "speciesid", DataType: "text"}, {Name: "note", DataType: "text", Label: "Old label"}}},
		{Name: "classification", SourceSheets: []string{"Species"}, Columns: []metadata.Column{{Name: "speciesid", DataType: "text", PrimaryKey: true}, {Name: "tags", DataType: "text"}}},
	}}).NormalizePresentation()
	latest, err := store.LatestMetadata(ctx)
	var base int64
	if err == nil {
		base = latest.Version
	} else {
		require.ErrorIs(t, err, sql.ErrNoRows)
	}
	first, err := store.SaveMetadata(ctx, base, doc, "apply-test")
	require.NoError(t, err)
	versions := []int64{first.Version}
	table.MetadataVersion = &first.Version
	tables := []string{table.TableData, table.TableMeta, table.TableSpecies, SourceCatalogName(table.TableData), SourceTableName(table.TableData, "main")}
	t.Cleanup(func() {
		require.NoError(t, store.CloseAutocomplete())
		require.NoError(t, replica.CloseAutocomplete())
		_, err := db.Exec(`DELETE FROM chemdb.tables WHERE created_at=$1`, stamp)
		require.NoError(t, err)
		for _, name := range tables {
			_, err = db.Exec(`DROP TABLE IF EXISTS ` + mustPGTable(t, name))
			require.NoError(t, err)
		}
		for _, version := range versions {
			_, err = db.Exec(`DELETE FROM chemdb.metadata_versions WHERE version=$1`, version)
			require.NoError(t, err)
		}
	})
	reserved, err := store.pgReserveTable(table)
	require.NoError(t, err)
	require.True(t, reserved)
	metaRows := [][]any{}
	for _, c := range presentationColumns(doc, "") {
		raw, err := json.Marshal(c)
		require.NoError(t, err)
		metaRows = append(metaRows, []any{c.Name, string(raw), c.Description, c.Label})
	}
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableMeta, []string{"column TEXT", "type TEXT", "description TEXT", "show_name TEXT"}, []string{"column"}, metaRows))
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableData, []string{"uuid TEXT", "speciesid TEXT", "note TEXT", "tags TEXT"}, []string{"uuid"}, [][]any{{"one", "plant", "newlysearchable", "family"}}))
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableSpecies, []string{"speciesid TEXT", "tags TEXT"}, []string{"speciesid"}, [][]any{{"plant", "family"}}))
	require.NoError(t, store.pgCreateAndBatchInsert(SourceTableName(table.TableData, "main"), []string{"source_row_key TEXT", "speciesid TEXT", "note TEXT"}, []string{"source_row_key"}, [][]any{{"one", "plant", "newlysearchable"}}))
	catalog := mustPGTable(t, SourceCatalogName(table.TableData))
	_, err = db.Exec(`CREATE TABLE ` + catalog + ` (virtual_name text PRIMARY KEY,physical_table text,entity_kind text,primary_column text,source_sheet_names text[],columns_json text)`)
	require.NoError(t, err)
	for _, sheet := range doc.Sheets {
		physical, key, kind := SourceTableName(table.TableData, sheet.Name), "source_row_key", "source"
		if sheet.Name == "classification" {
			physical, key, kind = table.TableSpecies, "speciesid", "species"
		}
		raw, err := json.Marshal(sheet.Columns)
		require.NoError(t, err)
		_, err = db.Exec(`INSERT INTO `+catalog+` VALUES($1,$2,$3,$4,$5,$6)`, sheet.Name, physical, kind, key, pq.Array(sheet.SourceSheets), string(raw))
		require.NoError(t, err)
	}
	require.NoError(t, store.pgSetTableOk(table))
	require.NoError(t, store.pgActivateTable(stamp))
	target := &MetadataApplyTarget{Timestamp: stamp, MetadataVersion: first.Version}
	check, err := store.CheckMetadataApply(ctx, doc)
	require.NoError(t, err)
	require.True(t, check.CanApply, check.Reasons)
	require.True(t, target.Timestamp.Equal(check.ActiveTable.Timestamp))
	require.Equal(t, target.MetadataVersion, check.ActiveTable.MetadataVersion)
	for _, s := range []*Store{store, replica} {
		s.WarmAutocomplete()
		awaitAutocompleteBuild(t, s)
		got, err := s.Autocomplete(ctx, "newlysearchable", []string{"note"}, 20, true)
		require.NoError(t, err)
		require.Empty(t, got)
	}
	changed := doc.NormalizePresentation()
	changed.Sheets[0].Columns[1].Label = ""
	changed.Sheets[0].Columns[1].Description = "Current note"
	changed.Sheets[0].Columns[1].Search = metadata.Presentation{Apply: true, Order: 1}
	changed.Sheets[1].CountColumn = "tags"
	changed.Sheets[0].ColumnGroups = []metadata.ColumnGroup{{Name: "linked", Columns: []string{"speciesid", "note"}}}
	savedOnly, err := store.SaveMetadata(ctx, first.Version, changed, "apply-test")
	require.NoError(t, err)
	versions = append(versions, savedOnly.Version)
	active, err := store.GetActiveTable(nil)
	require.NoError(t, err)
	require.Equal(t, first.Version, *active.MetadataVersion, "omitted apply preserves the original pin")
	beforeApply, err := NewSearchReader(replica).FetchMetadata(nil)
	require.NoError(t, err)
	require.Empty(t, beforeApply.ColumnGroups)
	applied, err := store.SaveMetadata(ctx, savedOnly.Version, changed, "apply-test", target)
	require.NoError(t, err)
	versions = append(versions, applied.Version)
	require.True(t, applied.Applied)
	active, err = store.GetActiveTable(nil)
	require.NoError(t, err)
	require.Equal(t, table.Version, active.Version, "scientific generation and chemistry fingerprints stay valid")
	require.Equal(t, applied.Version, *active.MetadataVersion)
	public, err := NewSearchReader(replica).FetchMetadata(nil)
	require.NoError(t, err)
	require.Equal(t, changed.Sheets[0].ColumnGroups, public.ColumnGroups)
	for _, c := range public.Metadata {
		if c.Column == "note" {
			require.True(t, c.Search.Apply)
			require.Equal(t, "note", c.Name)
			require.Equal(t, "Current note", c.Description)
		}
	}
	counts, err := replica.EntityCountColumns(ctx, active)
	require.NoError(t, err)
	require.Equal(t, "tags", counts["species"])
	source, err := replica.GetCatalogRecordByID(ctx, "species", "plant")
	require.NoError(t, err)
	require.Equal(t, "family", source.Item["tags"])
	// A warmed second replica must never serve its old search-scope index.
	_, err = replica.Autocomplete(ctx, "newlysearchable", []string{"note"}, 20, true)
	require.ErrorIs(t, err, chemistry.ErrBusy)
	for _, s := range []*Store{store, replica} {
		awaitAutocompleteBuild(t, s)
		got, err := s.Autocomplete(ctx, "newlysearchable", []string{"note"}, 20, true)
		require.NoError(t, err)
		require.Len(t, got, 1)
		require.Equal(t, "note", got[0].ShowName)
	}
	// A search captured before the repin cannot mix old columns with new groups.
	_, err = store.SearchEntityGroups(ctx, tableVersion(table), []map[string]any{{"speciesid": "plant"}})
	require.ErrorContains(t, err, "active dataset changed")
	// A stale checked pin cannot publish a version or target a different dataset.
	_, err = store.SaveMetadata(ctx, applied.Version, changed, "apply-test", target)
	var applyError *MetadataApplyError
	require.ErrorAs(t, err, &applyError)
	require.False(t, applyError.Check.CanApply)
	target.MetadataVersion = applied.Version
	incompatible := changed.NormalizePresentation()
	incompatible.Sheets[0].Columns[1].DataType = "set"
	check, err = store.CheckMetadataApply(ctx, incompatible)
	require.NoError(t, err)
	require.False(t, check.CanApply)
	_, err = store.SaveMetadata(ctx, applied.Version, incompatible, "apply-test", target)
	require.ErrorAs(t, err, &applyError)
	// A metadata write failure rolls back the version insert and pin together.
	_, err = db.Exec(`DELETE FROM ` + mustPGTable(t, table.TableMeta) + ` WHERE "column"='note'`)
	require.NoError(t, err)
	_, err = store.SaveMetadata(ctx, applied.Version, changed, "apply-test", target)
	require.Error(t, err)
	latest, err = store.LatestMetadata(ctx)
	require.NoError(t, err)
	require.Equal(t, applied.Version, latest.Version)
	active, err = store.GetActiveTable(nil)
	require.NoError(t, err)
	require.Equal(t, applied.Version, *active.MetadataVersion)
	var observations int
	require.NoError(t, db.QueryRow(`SELECT count(*) FROM `+mustPGTable(t, table.TableData)).Scan(&observations))
	require.Equal(t, 1, observations)
	_, err = db.Exec(`ALTER TABLE ` + mustPGTable(t, SourceTableName(table.TableData, "main")) + ` DROP COLUMN note`)
	require.NoError(t, err)
	check, err = store.CheckMetadataApply(ctx, changed)
	require.NoError(t, err)
	require.False(t, check.CanApply)
	require.Contains(t, check.Reasons[0], "note")
	_, err = db.Exec(`UPDATE chemdb.tables SET is_active=false WHERE created_at=$1`, stamp)
	require.NoError(t, err)
	check, err = store.CheckMetadataApply(ctx, changed)
	require.NoError(t, err)
	require.False(t, check.CanApply)
	require.Nil(t, check.ActiveTable)
}
