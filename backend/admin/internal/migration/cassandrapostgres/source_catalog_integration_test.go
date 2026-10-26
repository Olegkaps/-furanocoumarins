//go:build integration

package cassandrapostgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"strconv"
	"testing"
	"time"

	"admin/internal/infrastructure/persistence/cassandra"
	"admin/internal/pkg/metadata"
	"github.com/gocql/gocql"
	"github.com/lib/pq"
	"github.com/stretchr/testify/require"
)

// These explicit opt-in variables must point at isolated disposable databases.
func TestCassandraPostgresSourceCatalogMigration(t *testing.T) {
	host, dsn := os.Getenv("TEST_CASSANDRA_HOST"), os.Getenv("TEST_POSTGRES_DSN")
	if host == "" || dsn == "" {
		t.Skip("TEST_CASSANDRA_HOST and TEST_POSTGRES_DSN required")
	}
	cluster := gocql.NewCluster(host)
	if port := os.Getenv("TEST_CASSANDRA_PORT"); port != "" {
		var err error
		cluster.Port, err = strconv.Atoi(port)
		require.NoError(t, err)
	}
	cluster.Timeout = 30 * time.Second
	cluster.ConnectTimeout = 30 * time.Second
	session, err := cluster.CreateSession()
	require.NoError(t, err)
	t.Cleanup(session.Close)
	db, err := sql.Open("postgres", dsn)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	// One reserved lock session plus a separate connection for copying tables.
	db.SetMaxOpenConns(2)
	ctx := context.Background()
	require.NoError(t, session.Query("CREATE KEYSPACE IF NOT EXISTS chemdb WITH replication = {'class':'SimpleStrategy','replication_factor':1}").Exec())
	for _, q := range []string{
		"CREATE TABLE IF NOT EXISTS chemdb.tables(created_at timestamp PRIMARY KEY,name text,version text,table_meta text,table_data text,table_species text,is_ok boolean,is_active boolean)",
		"CREATE TABLE IF NOT EXISTS chemdb.bibtex(article_id text PRIMARY KEY,bibtex_text text)",
		"CREATE TABLE IF NOT EXISTS chemdb.pages(name text PRIMARY KEY,url text)",
	} {
		require.NoError(t, session.Query(q).Exec())
	}
	// Refuse unrelated data: this full-snapshot fixture must not migrate it.
	var registered int
	require.NoError(t, session.Query("SELECT count(*) FROM chemdb.tables").Scan(&registered))
	require.Zero(t, registered, "isolated Cassandra source required")
	prefix := "entity_T_" + strconv.FormatInt(time.Now().UnixNano(), 10)
	names := []string{}
	stamps := []time.Time{}
	ownedVersions := map[int64]bool{}
	t.Cleanup(func() {
		for _, stamp := range stamps {
			var pin sql.NullInt64
			if db.QueryRow("SELECT metadata_version FROM chemdb.tables WHERE created_at=$1", stamp).Scan(&pin) == nil && pin.Valid {
				ownedVersions[pin.Int64] = true
			}
			_ = session.Query("DELETE FROM chemdb.tables WHERE created_at=?", stamp).Exec()
			_, _ = db.Exec("DELETE FROM chemdb.tables WHERE created_at=$1", stamp)
		}
		for version := range ownedVersions {
			_, _ = db.Exec("DELETE FROM chemdb.metadata_versions WHERE version=$1", version)
		}
		for _, name := range names {
			_ = session.Query("DROP TABLE IF EXISTS " + name).Exec()
			q, _ := quotedQualified(name)
			_, _ = db.Exec("DROP TABLE IF EXISTS " + q)
			_, _ = db.Exec("DELETE FROM chemdb.cassandra_migrations WHERE table_name=$1", name)
		}
		_, _ = db.Exec("DELETE FROM chemdb.cassandra_migrations WHERE table_name IN ('chemdb.tables','chemdb.bibtex','chemdb.pages')")
	})
	var chemicals, dataWithCatalog string
	metas := map[time.Time]string{}
	for i, withCatalog := range []bool{false, true} {
		data := "chemdb." + prefix + strconv.Itoa(i)
		meta, species := data+"_meta", data+"_species"
		names = append(names, data, meta, species)
		require.NoError(t, session.Query("CREATE TABLE "+data+"(id text PRIMARY KEY,chemical_id text,species_id text,species text,genus text,aliases set<text>)").Exec())
		require.NoError(t, session.Query("INSERT INTO "+data+"(id,chemical_id,species_id,species,genus,aliases) VALUES(?,?,?,?,?,?)", "observation", "chemical-present", "species-present", "archangelica", "Angelica", []string{"Bergapten"}).Exec())
		require.NoError(t, session.Query("CREATE TABLE "+species+"(species_id text PRIMARY KEY,species text,genus text)").Exec())
		require.NoError(t, session.Query("INSERT INTO "+species+"(species_id,species,genus) VALUES(?,?,?)", "species-present", "archangelica", "Angelica").Exec())
		require.NoError(t, session.Query("CREATE TABLE "+meta+"(\"column\" text PRIMARY KEY,sheet text,\"type\" text,description text,show_name text)").Exec())
		mainColumns := [][]string{{"main", "id", "primary", "", "Observation"}, {"main", "chemical_id", "external[structures]", "", "Chemical ID"}, {"main", "species_id", "external[classification]", "", "Species ID"}}
		classificationColumns := [][]string{{"classification", "species_id", "primary", "", "Species ID"}, {"classification", "species", "clas[0] search", "", "Species"}, {"classification", "genus", "clas[1] search", "", "Genus"}}
		structureColumns := [][]string{{"structures", "chemical_id", "primary", "", "Chemical ID"}, {"structures", "aliases", "set[<>] search chemical", "", "Aliases"}}
		joinedColumns := append(append([][]string{}, mainColumns...), classificationColumns[1:]...)
		joinedColumns = append(joinedColumns, structureColumns[1])
		for _, column := range joinedColumns {
			require.NoError(t, session.Query("INSERT INTO "+meta+"(sheet,\"column\",\"type\",description,show_name) VALUES(?,?,?,?,?)", column[0], column[1], column[2], column[3], column[4]).Exec())
		}
		stamp := time.Now().UTC().Truncate(time.Millisecond).Add(time.Duration(i) * time.Second)
		stamps = append(stamps, stamp)
		metas[stamp] = meta
		require.NoError(t, session.Query("INSERT INTO chemdb.tables(created_at,name,version,table_meta,table_data,table_species,is_ok,is_active) VALUES(?,?,?,?,?,?,?,?)", stamp, prefix+strconv.Itoa(i), "v2", meta, data, species, true, false).Exec())
		found, err := discoverSourceTables(ctx, session, data, species)
		require.NoError(t, err)
		require.Empty(t, found)
		if !withCatalog {
			continue
		}
		dataWithCatalog = data
		catalog := cassandra.SourceCatalogName(data)
		chemicals = cassandra.SourceTableName(data, "structures")
		main := cassandra.SourceTableName(data, "main")
		names = append(names, catalog, chemicals, main)
		require.NoError(t, session.Query("CREATE TABLE "+catalog+"(virtual_name text PRIMARY KEY,physical_table text,entity_kind text,primary_column text,source_sheet_names set<text>,columns_json text,provenance text)").Exec())
		require.NoError(t, session.Query("CREATE TABLE "+chemicals+"(chemical_id text PRIMARY KEY,aliases set<text>)").Exec())
		require.NoError(t, session.Query("INSERT INTO "+chemicals+"(chemical_id,aliases) VALUES(?,?)", "chemical-present", []string{"Bergapten"}).Exec())
		require.NoError(t, session.Query("INSERT INTO "+chemicals+"(chemical_id,aliases) VALUES(?,?)", "unreferenced", []string{"Bergapten", "Psoralen"}).Exec())
		require.NoError(t, session.Query("CREATE TABLE "+main+"(id text PRIMARY KEY,chemical_id text,species_id text)").Exec())
		require.NoError(t, session.Query("INSERT INTO "+main+"(id,chemical_id,species_id) VALUES(?,?,?)", "observation", "chemical-present", "species-present").Exec())
		for _, source := range []struct {
			name, physical, kind, primary, sheet string
			columns                              [][]string
		}{
			{"main", main, "source", "id", "observations", mainColumns},
			{"classification", species, "species", "species_id", "species", classificationColumns},
			{"structures", chemicals, "chemicals", "chemical_id", "chemicals", structureColumns},
		} {
			encoded, err := json.Marshal(source.columns)
			require.NoError(t, err)
			require.NoError(t, session.Query("INSERT INTO "+catalog+"(virtual_name,physical_table,entity_kind,primary_column,source_sheet_names,columns_json,provenance) VALUES(?,?,?,?,?,?,?)", source.name, source.physical, source.kind, source.primary, []string{source.sheet}, string(encoded), "workbook_postprocessed_unjoined").Exec())
		}
		found, err = discoverSourceTables(ctx, session, data, species)
		require.NoError(t, err)
		require.ElementsMatch(t, []string{catalog, chemicals, main, species}, found)
	}
	require.NoError(t, RunCassandraToPostgres(ctx, session, db))
	pins := map[time.Time]int64{}
	documents := map[time.Time]string{}
	verifyMetadata := func() {
		for _, stamp := range stamps {
			var version int64
			var storageVersion, definitionStorageVersion int
			var document string
			require.NoError(t, db.QueryRow(`SELECT t.metadata_version,t.metadata_storage_version,m.metadata_storage_version,m.document::text FROM chemdb.tables t JOIN chemdb.metadata_versions m ON m.version=t.metadata_version WHERE t.created_at=$1`, stamp).Scan(&version, &storageVersion, &definitionStorageVersion, &document))
			ownedVersions[version] = true
			if pin, exists := pins[stamp]; exists {
				require.Equal(t, pin, version, "reruns retain the pinned metadata version")
				require.Equal(t, documents[stamp], document, "reruns retain canonical metadata definitions")
			}
			pins[stamp], documents[stamp] = version, document
			require.Equal(t, 1, storageVersion)
			require.Equal(t, 1, definitionStorageVersion)
			var definition metadata.Document
			require.NoError(t, json.Unmarshal([]byte(document), &definition))
			if stamp.Equal(stamps[1]) {
				require.True(t, definition.Importable, "complete source catalogs recover an importable pinned definition")
			} else {
				require.False(t, definition.Importable, "joined-only history cannot invent workbook source mappings")
				require.NotEmpty(t, definition.LegacyMetadata)
			}
			quoted, err := quotedQualified(metas[stamp])
			require.NoError(t, err)
			rows, err := db.Query(`SELECT "column",type FROM ` + quoted)
			require.NoError(t, err)
			columns := map[string]metadata.Column{}
			for rows.Next() {
				var name, raw string
				require.NoError(t, rows.Scan(&name, &raw))
				column, err := metadata.DecodeColumn(raw)
				require.NoError(t, err)
				require.Equal(t, name, column.Name)
				columns[name] = column
			}
			require.NoError(t, rows.Err())
			require.NoError(t, rows.Close())
			require.Len(t, columns, 6)
			require.Equal(t, "set", columns["aliases"].DataType)
			require.Equal(t, &metadata.Classification{Level: 0}, columns["species"].Classification)
		}
		quoted, err := quotedQualified(cassandra.SourceCatalogName(dataWithCatalog))
		require.NoError(t, err)
		var raw string
		require.NoError(t, db.QueryRow("SELECT columns_json FROM "+quoted+" WHERE virtual_name='structures'").Scan(&raw))
		columns, err := metadata.DecodeColumns([]byte(raw))
		require.NoError(t, err)
		require.Len(t, columns, 2)
		require.Equal(t, "chemical_id", columns[0].Name)
		require.True(t, columns[0].PrimaryKey)
		require.Equal(t, "set", columns[1].DataType)
		for _, name := range names {
			checksum, count, err := sourceFingerprint(ctx, session, name)
			require.NoError(t, err)
			var savedChecksum string
			var savedCount int64
			require.NoError(t, db.QueryRow("SELECT checksum,rows FROM chemdb.cassandra_migrations WHERE table_name=$1", name).Scan(&savedChecksum, &savedCount))
			require.Equal(t, checksum, savedChecksum, "manifest retains the original source fingerprint")
			require.Equal(t, count, savedCount)
		}
	}
	verifyMetadata()
	require.NoError(t, RunCassandraToPostgres(ctx, session, db), "identical rerun")
	verifyMetadata()
	var aliases pq.StringArray
	q, _ := quotedQualified(chemicals)
	require.NoError(t, db.QueryRow("SELECT aliases FROM "+q+" WHERE chemical_id='unreferenced'").Scan(&aliases))
	require.ElementsMatch(t, []string{"Bergapten", "Psoralen"}, []string(aliases))
	q, _ = quotedQualified(cassandra.SourceCatalogName(dataWithCatalog))
	var provenance string
	require.NoError(t, db.QueryRow("SELECT provenance FROM "+q+" WHERE virtual_name='structures'").Scan(&provenance))
	require.Equal(t, "workbook_postprocessed_unjoined", provenance)
	require.NoError(t, session.Query("UPDATE "+chemicals+" SET aliases=? WHERE chemical_id=?", []string{"Changed"}, "unreferenced").Exec())
	require.ErrorContains(t, RunCassandraToPostgres(ctx, session, db), "conflicting completed migration")
	require.NoError(t, session.Query("UPDATE "+chemicals+" SET aliases=? WHERE chemical_id=?", []string{"Bergapten", "Psoralen"}, "unreferenced").Exec())
	require.NoError(t, session.Query("DROP TABLE "+cassandra.SourceCatalogName(dataWithCatalog)).Exec())
	require.ErrorContains(t, RunCassandraToPostgres(ctx, session, db), "source catalog disappeared")
}
