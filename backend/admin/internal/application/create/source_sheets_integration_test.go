//go:build integration

package create_test

import (
	"context"
	"database/sql"
	"os"
	"strings"
	"testing"
	"time"

	appcreate "admin/internal/application/create"
	"admin/internal/infrastructure/logging"
	"admin/internal/infrastructure/persistence/cassandra"
	"github.com/lib/pq"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestPostgresImportPreservesSourceEntitiesAndCleansUp(t *testing.T) {
	dsn := os.Getenv("TEST_POSTGRES_DSN")
	if dsn == "" {
		t.Skip("TEST_POSTGRES_DSN required")
	}
	db, err := sql.Open("postgres", dsn)
	require.NoError(t, err)
	defer db.Close()
	store := cassandra.NewPostgresStore(db)
	require.NoError(t, store.EnsureActivationSchema(context.Background()))
	bibID := "source-test-" + time.Now().Format("150405.000000000")
	_, err = db.Exec("INSERT INTO chemdb.bibtex(article_id,bibtex_text) VALUES($1,$2)", bibID, "authoritative-publication")
	require.NoError(t, err)
	defer db.Exec("DELETE FROM chemdb.bibtex WHERE article_id=$1", bibID)
	f := sourceWorkbook(t)
	defer f.Close()
	require.NoError(t, f.SetSheetRow("meta", "A15", &[]any{"structures", "names", "text", "", "Name"}))
	require.NoError(t, f.SetSheetRow("chemicals", "C1", &[]any{"names"}))
	require.NoError(t, f.SetCellValue("chemicals", "C2", "Zed"))
	require.NoError(t, f.SetCellValue("chemicals", "C3", " Alpha=Second alias"))
	require.NoError(t, f.SetSheetRow("chemicals", "A4", &[]any{"chem-zdup", "Alias", "alpha"}))
	require.NoError(t, f.SetSheetRow("chemicals", "A5", &[]any{"zz-empty", "Alias", "=Ignored"}))
	require.NoError(t, f.SetCellValue("meta", "C10", "text clas[0]"))
	require.NoError(t, f.SetSheetRow("meta", "A16", &[]any{"classification", "genus", "text clas[1]", "", "Genus"}))
	require.NoError(t, f.SetCellValue("species", "C1", "genus"))
	require.NoError(t, f.SetCellValue("species", "C2", "Zanthoxylum"))
	require.NoError(t, f.SetCellValue("species", "C3", "Angelica"))
	document, err := fixtureMetadata(f, "meta")
	require.NoError(t, err)
	var base int64
	latest, err := store.LatestMetadata(context.Background())
	if err == nil {
		base = latest.Version
	} else {
		require.ErrorIs(t, err, sql.ErrNoRows)
	}
	var previousActive sql.NullTime
	err = db.QueryRow("SELECT created_at FROM chemdb.tables WHERE is_active").Scan(&previousActive)
	require.True(t, err == nil || err == sql.ErrNoRows)
	version, err := store.SaveMetadata(context.Background(), base, document, "source-integration")
	require.NoError(t, err)
	quote := func(name string) string {
		return pq.QuoteIdentifier("chemdb") + "." + pq.QuoteIdentifier(name[len("chemdb."):])
	}
	var ownNames []string
	corruptedPublications := map[string]string{}
	defer func() {
		_, err := db.Exec("UPDATE chemdb.tables SET is_active=COALESCE(created_at=$1,false)", previousActive)
		assert.NoError(t, err)
		assert.NoError(t, store.CloseAutocomplete())
		for catalog, physical := range corruptedPublications {
			_, err := db.Exec("UPDATE "+quote(catalog)+" SET physical_table=$1 WHERE virtual_name='publications'", physical)
			assert.NoError(t, err)
		}
		for _, name := range ownNames {
			var stamp time.Time
			var data string
			err := db.QueryRow(`SELECT created_at,table_data FROM chemdb.tables WHERE name=$1 AND metadata_version=$2`, name, version.Version).Scan(&stamp, &data)
			if err == sql.ErrNoRows {
				continue
			}
			if !assert.NoError(t, err) {
				continue
			}
			_, err = db.Exec(`DELETE FROM chemdb.structure_index_versions WHERE owner=$1 AND dataset=$2`, stamp, data)
			if !assert.NoError(t, err) {
				continue
			}
			aged := stamp.Add(-10 * time.Minute)
			_, err = db.Exec(`UPDATE chemdb.tables SET created_at=$1 WHERE created_at=$2`, aged, stamp)
			if assert.NoError(t, err) {
				assert.NoError(t, store.DeleteTable(nil, aged))
			}
		}
		_, err = db.Exec(`DELETE FROM chemdb.metadata_versions WHERE version=$1`, version.Version)
		assert.NoError(t, err)
	}()
	// Reimporting the same workbook creates independent version-owned originals.
	for iteration := 0; iteration < 2; iteration++ {
		name := "source-integration-" + time.Now().Format("150405.000000000")
		ownNames = append(ownNames, name)
		_, err = appcreate.ImportTableWithMetadata(store, f, document, version.Version, name, logging.Nop{})
		require.NoError(t, err)
		tables, err := store.GetAllTables()
		require.NoError(t, err)
		var table *cassandra.Table
		for _, candidate := range tables {
			if candidate.Name == name {
				table = candidate
				break
			}
		}
		require.NotNil(t, table)
		require.True(t, table.IsOk)
		catalog := cassandra.SourceCatalogName(table.TableData)
		rows, err := db.Query("SELECT virtual_name,physical_table,provenance FROM " + quote(catalog))
		require.NoError(t, err)
		physical := map[string]string{}
		for rows.Next() {
			var virtual, name, provenance string
			require.NoError(t, rows.Scan(&virtual, &name, &provenance))
			require.Equal(t, "workbook_postprocessed_unjoined", provenance)
			physical[virtual] = name
		}
		require.NoError(t, rows.Err())
		rows.Close()
		require.Len(t, physical, 4)
		_, err = db.Exec("UPDATE chemdb.tables SET is_active=(created_at=$1)", table.Timestamp)
		require.NoError(t, err)
		first, err := store.GetCatalogPage(context.Background(), "chemicals", "", "", 1)
		require.NoError(t, err)
		require.Equal(t, "chem-unused", first.Items[0]["chemical_id"])
		second, err := store.GetCatalogPage(context.Background(), "chemicals", first.NextCursor, "", 1)
		require.NoError(t, err)
		require.Equal(t, "chem-zdup", second.Items[0]["chemical_id"])
		back, err := store.GetCatalogPage(context.Background(), "chemicals", "", second.PreviousCursor, 1)
		require.NoError(t, err)
		require.Equal(t, first.Items, back.Items)
		third, err := store.GetCatalogPage(context.Background(), "chemicals", second.NextCursor, "", 2)
		require.NoError(t, err)
		require.Equal(t, "chem-1", third.Items[0]["chemical_id"])
		require.Equal(t, "zz-empty", third.Items[1]["chemical_id"])
		require.Empty(t, third.NextCursor)
		species, err := store.GetCatalogPage(context.Background(), "species", "", "", 1)
		require.NoError(t, err)
		require.Equal(t, "sp-unused", species.Items[0]["species_id"])
		_, err = db.Exec("UPDATE chemdb.tables SET is_active=COALESCE(created_at=$1,false)", previousActive)
		require.NoError(t, err)
		var indexDefinition string
		require.NoError(t, db.QueryRow("SELECT indexdef FROM pg_indexes WHERE schemaname='chemdb' AND tablename=$1 AND indexdef LIKE '%lower(%'", physical["structures"][len("chemdb."):]).Scan(&indexDefinition))
		require.Contains(t, indexDefinition, "chemical_id")
		var expression string
		require.NoError(t, db.QueryRow("SELECT pg_get_indexdef(indexrelid,1,true) FROM pg_index WHERE indrelid=$1::regclass AND pg_get_indexdef(indexrelid) LIKE '%lower(%'", quote(physical["structures"])).Scan(&expression))
		// The single-column deparser omits the index's collation. Page seeks
		// explicitly use C for the expression and the bound cursor name.
		expression = "(" + expression + ") COLLATE \"C\""
		planTx, err := db.Begin()
		require.NoError(t, err)
		_, err = planTx.Exec("SET LOCAL enable_seqscan=off")
		require.NoError(t, err)
		planRows, err := planTx.Query("EXPLAIN SELECT * FROM "+quote(physical["structures"])+" WHERE ("+expression+",chemical_id)>($1 COLLATE \"C\",$2) ORDER BY "+expression+",chemical_id LIMIT 2", "alpha", "chem-unused")
		require.NoError(t, err)
		var plan []string
		for planRows.Next() {
			var line string
			require.NoError(t, planRows.Scan(&line))
			plan = append(plan, line)
		}
		require.NoError(t, planRows.Err())
		require.NoError(t, planRows.Close())
		require.NoError(t, planTx.Rollback())
		require.Contains(t, strings.Join(plan, "\n"), "Index Scan")
		require.Contains(t, strings.Join(plan, "\n"), "Index Cond:")
		require.NotContains(t, strings.Join(plan, "\n"), "Sort")
		var aliases pq.StringArray
		require.NoError(t, db.QueryRow("SELECT aliases FROM "+quote(physical["structures"])+" WHERE chemical_id='chem-unused'").Scan(&aliases))
		require.Equal(t, []string{"Unreferenced"}, []string(aliases))
		for virtual, count := range map[string]int{"structures": 4, "classification": 2, "publications": 1, "main": 1} {
			var actual int
			require.NoError(t, db.QueryRow("SELECT count(*) FROM "+quote(physical[virtual])).Scan(&actual))
			require.Equal(t, count, actual)
		}
		var linkedChemical string
		require.NoError(t, db.QueryRow("SELECT chemical_id FROM "+quote(physical["main"])).Scan(&linkedChemical))
		require.Equal(t, "chem-1", linkedChemical)
		var value string
		require.NoError(t, db.QueryRow("SELECT title FROM "+quote(physical["publications"])+" WHERE paper_id='paper-unused'").Scan(&value))
		require.Equal(t, "Unreferenced publication", value)
		require.NoError(t, db.QueryRow("SELECT species_name FROM "+quote(physical["classification"])+" WHERE species_id='sp-unused'").Scan(&value))
		require.Equal(t, "Unreferenced species", value)
		// Age only this isolated test record to exercise normal deletion policy.
		_, err = db.Exec(`DELETE FROM chemdb.structure_index_versions WHERE owner=$1 AND dataset=$2`, table.Timestamp, table.TableData)
		require.NoError(t, err)
		aged := table.Timestamp.Add(-10 * time.Minute)
		_, err = db.Exec("UPDATE chemdb.tables SET created_at=$1 WHERE created_at=$2", aged, table.Timestamp)
		require.NoError(t, err)
		// Catalog corruption must fail closed, never drop global publication data.
		corruptedPublications[catalog] = physical["publications"]
		_, err = db.Exec("UPDATE " + quote(catalog) + " SET physical_table='chemdb.bibtex' WHERE virtual_name='publications'")
		require.NoError(t, err)
		require.ErrorContains(t, store.DeleteTable(nil, aged), "invalid source table")
		var retained bool
		require.NoError(t, db.QueryRow("SELECT EXISTS(SELECT 1 FROM chemdb.tables WHERE created_at=$1)", aged).Scan(&retained))
		require.True(t, retained)
		_, err = db.Exec("UPDATE "+quote(catalog)+" SET physical_table=$1 WHERE virtual_name='publications'", physical["publications"])
		require.NoError(t, err)
		delete(corruptedPublications, catalog)
		require.NoError(t, store.DeleteTable(nil, aged))
		for _, name := range append([]string{catalog, table.TableData, table.TableMeta}, physical["main"], physical["classification"], physical["structures"], physical["publications"]) {
			var exists bool
			require.NoError(t, db.QueryRow("SELECT to_regclass($1) IS NOT NULL", quote(name)).Scan(&exists))
			require.False(t, exists, name)
		}
		var bibtex string
		require.NoError(t, db.QueryRow("SELECT bibtex_text FROM chemdb.bibtex WHERE article_id=$1", bibID).Scan(&bibtex))
		require.Equal(t, "authoritative-publication", bibtex)
	}
}
