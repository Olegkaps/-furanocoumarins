//go:build integration && rdkit

package cassandra

import (
	"admin/internal/chemistry"
	domainsearch "admin/internal/domain/search"
	"context"
	"fmt"
	"github.com/lib/pq"
	"github.com/stretchr/testify/require"
	"strings"
	"testing"
	"time"
)

func TestAutocompletePostgresStructureFullResults(t *testing.T) {
	db := postgresIntegrationDB(t)
	db.SetMaxOpenConns(1) // A failed COPY must leave this connection reusable.
	store := NewPostgresStore(db)
	ctx := context.Background()
	require.NoError(t, store.EnsureActivationSchema(ctx))
	t.Cleanup(func() { require.NoError(t, store.CloseAutocomplete()) })
	stamp := time.Now().UTC().Truncate(time.Microsecond)
	suffix := fmt.Sprint(stamp.UnixMicro())
	table := &Table{Timestamp: stamp, Name: "structure search integration", Version: "v2.0", TableMeta: "chemdb.structure_meta_" + suffix, TableData: "chemdb.structure_data_" + suffix, TableSpecies: "chemdb.structure_species_" + suffix}
	t.Cleanup(func() {
		_, err := db.Exec(`DELETE FROM chemdb.tables WHERE created_at=$1`, stamp)
		require.NoError(t, err)
		for _, n := range []string{table.TableData, table.TableMeta, table.TableSpecies} {
			_, err = db.Exec("DROP TABLE IF EXISTS " + mustPGTable(t, n))
			require.NoError(t, err)
		}
	})
	reserved, err := store.pgReserveTable(table)
	require.NoError(t, err)
	require.True(t, reserved)
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableMeta, []string{"column TEXT", "type TEXT", "description TEXT", "show_name TEXT"}, []string{"column"}, [][]any{{"id", `{"name":"id","data_type":"text"}`, "", "ID"}, {"smiles", `{"name":"smiles","data_type":"text","smiles":true}`, "", "Structure"}, {"species", `{"name":"species","data_type":"text","domain":"species","search":{"apply":true,"order":3}}`, "", "Species"}, {"structures", `{"name":"structures","data_type":"set","smiles":true}`, "", "Structures"}}))
	data := [][]any{}
	for n := 1; n <= 140; n++ {
		for _, species := range []string{"a", "b"} {
			data = append(data, []any{fmt.Sprintf("%d%s", n, species), strings.Repeat("C", n), species, []string{strings.Repeat("C", n), "N"}})
		}
	}
	data = append(data, []any{"water", "O", "a", []string{}})
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableData, []string{"id TEXT", "smiles TEXT", "species TEXT", "structures SET<TEXT>"}, []string{"id"}, data))
	_, err = db.Exec("INSERT INTO " + mustPGTable(t, table.TableData) + " (id,structures) VALUES ('null-structure',NULL)")
	require.NoError(t, err)
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableSpecies, []string{"name TEXT"}, []string{"name"}, nil))
	// An imported dataset must already have its persistent generation before
	// readiness is published, even though it has never been activated.
	require.NoError(t, (&postgresImporter{store: store}).SetTableOk(table))
	var importedRevision string
	require.NoError(t, db.QueryRow("SELECT revision FROM chemdb.structure_index_versions WHERE dataset=$1", table.TableData).Scan(&importedRevision))
	require.Contains(t, importedRevision, structureFeatureVersion)
	require.NoError(t, store.pgActivateTable(stamp))
	dataset, _, revision, err := store.structureVersion(ctx)
	require.NoError(t, err)
	require.NoError(t, store.ensureStructureIndex(ctx, dataset, revision))
	var originalRevision string
	var originalID int64
	require.NoError(t, db.QueryRow("SELECT revision FROM chemdb.structure_index_versions WHERE dataset=$1", table.TableData).Scan(&originalRevision))
	require.NoError(t, db.QueryRow("SELECT min(id) FROM chemdb.structure_candidates WHERE dataset=$1", table.TableData).Scan(&originalID))
	// New backend instances reuse persisted fingerprints; bibliography updates do not invalidate them.
	restarted := NewPostgresStore(db)
	_, err = db.Exec("UPDATE chemdb.autocomplete_generation SET generation=generation+1 WHERE id=1")
	require.NoError(t, err)
	require.NoError(t, restarted.BuildStructureIndex(ctx))
	var persistedID int64
	require.NoError(t, db.QueryRow("SELECT min(id) FROM chemdb.structure_candidates WHERE dataset=$1", table.TableData).Scan(&persistedID))
	require.Equal(t, originalID, persistedID)
	// A failed replacement leaves the previous complete generation intact.
	_, err = db.Exec("UPDATE chemdb.tables SET version=version||'-replacement' WHERE created_at=$1", stamp)
	require.NoError(t, err)
	// Batch deadlines abort atomically even while the overall build context is
	// healthy; increasing the configured budget permits the ordinary retry.
	t.Setenv("FURANO_STRUCTURE_BATCH_TIMEOUT", "1ns")
	buildErr := store.BuildStructureIndex(ctx)
	require.ErrorIs(t, buildErr, context.DeadlineExceeded)
	require.ErrorContains(t, buildErr, "column smiles batch at 0")
	require.ErrorContains(t, buildErr, "timeout 1ns, build context <nil>")
	var timeoutRevision string
	require.NoError(t, db.QueryRow("SELECT revision FROM chemdb.structure_index_versions WHERE dataset=$1", table.TableData).Scan(&timeoutRevision))
	require.Equal(t, originalRevision, timeoutRevision)
	t.Setenv("FURANO_STRUCTURE_BATCH_TIMEOUT", "30s")
	_, err = db.Exec(`CREATE OR REPLACE FUNCTION chemdb.reject_structure_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced build failure'; END $$; CREATE TRIGGER reject_structure_test BEFORE INSERT ON chemdb.structure_candidates FOR EACH ROW EXECUTE FUNCTION chemdb.reject_structure_test()`)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, _ = db.Exec("DROP TRIGGER IF EXISTS reject_structure_test ON chemdb.structure_candidates; DROP FUNCTION IF EXISTS chemdb.reject_structure_test()")
	})
	var connectionPID int
	require.NoError(t, db.QueryRowContext(ctx, "SELECT pg_backend_pid()").Scan(&connectionPID))
	for attempt := 0; attempt < 10; attempt++ {
		// Multiple batches exceed lib/pq's COPY buffer, so the trigger error can
		// arrive during a row Exec as well as at the final flush.
		failureCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		buildErr := store.BuildStructureIndex(failureCtx)
		contextErr := failureCtx.Err()
		cancel()
		require.NoError(t, contextErr, "failed COPY must finish before its deadline")
		require.ErrorContains(t, buildErr, "forced build failure")
		var reusedPID int
		var revision string
		var firstID int64
		require.NoError(t, db.QueryRowContext(ctx, "SELECT pg_backend_pid()").Scan(&reusedPID))
		require.Equal(t, connectionPID, reusedPID, "rollback must preserve a usable connection")
		require.NoError(t, db.QueryRowContext(ctx, "SELECT revision FROM chemdb.structure_index_versions WHERE dataset=$1", table.TableData).Scan(&revision))
		require.Equal(t, originalRevision, revision)
		require.NoError(t, db.QueryRowContext(ctx, "SELECT min(id) FROM chemdb.structure_candidates WHERE dataset=$1", table.TableData).Scan(&firstID))
		require.Equal(t, originalID, firstID, "failed replacement must preserve original candidates")
	}
	_, err = db.Exec("DROP TRIGGER reject_structure_test ON chemdb.structure_candidates; DROP FUNCTION chemdb.reject_structure_test()")
	require.NoError(t, err)
	var afterFailure string
	require.NoError(t, db.QueryRow("SELECT revision FROM chemdb.structure_index_versions WHERE dataset=$1", table.TableData).Scan(&afterFailure))
	require.Equal(t, originalRevision, afterFailure)
	require.NoError(t, store.BuildStructureIndex(ctx))
	reader := NewSearchReader(restarted)
	staleVersion := domainsearch.TableVersion{Timestamp: stamp, Version: table.Version, TableData: table.TableData}
	_, err = reader.FetchSearchData(nil, staleVersion, "smiles SUBSTRUCTURE 'C'", "id")
	require.ErrorContains(t, err, "active dataset changed")
	version, err := reader.ActiveTableVersion(nil)
	require.NoError(t, err)
	for _, tc := range []struct {
		query string
		count int
	}{
		{"smiles SUBSTRUCTURE 'C'", 280},
		{"structures SUBSTRUCTURE 'C'", 280},
		{"structures SUBSTRUCTURE 'N'", 280},
		{"structures SUBSTRUCTURE 'O'", 0},
		{"structures SUBSTRUCTURE 'C' AND species = 'b'", 140},
		{"smiles SUBSTRUCTURE 'C' AND species = 'a'", 140},
		{"(smiles SUBSTRUCTURE 'C' AND species = 'b') OR id = 'water'", 141},
		{"smiles SUBSTRUCTURE 'N' OR id = 'water'", 1},
		{"smiles = 'CC'", 2},
		{"smiles SUBSTRUCTURE 'C1CCCCCCC1'", 0},
	} {
		rows, err := reader.FetchSearchData(nil, version, tc.query, "id,smiles,species")
		require.NoError(t, err, tc.query)
		require.Len(t, rows, tc.count, tc.query)
	}
	_, err = reader.FetchSearchData(nil, version, "smiles SUBSTRUCTURE 'C1bad'", "id")
	require.ErrorIs(t, err, chemistry.ErrInvalidSMILES)
	wrong := version
	wrong.TableData = "chemdb.not_active"
	_, err = reader.FetchSearchData(nil, wrong, "smiles SUBSTRUCTURE 'C'", "id")
	require.ErrorContains(t, err, "active dataset changed")
	// Exercise stronger features through persistent arrays, including asymmetric
	// relaxations: explicit oxygen/double bonds stay required in relaxed modes.
	featureValues := []string{"CO", "CN", "CCO", "C=C", "CC", "C=O", "C1=CC(=O)OC2=CC3=C(C=CO3)C=C21", "C1=CC2=C(C=CO2)C3=C1C=CC(=O)O3"}
	for n, smiles := range featureValues {
		_, err = db.Exec("INSERT INTO "+mustPGTable(t, table.TableData)+" (id,smiles,species,structures) VALUES ($1,$2,'feature',ARRAY[$2]::text[])", fmt.Sprintf("feature-%d", n), smiles)
		require.NoError(t, err)
	}
	_, err = db.Exec("UPDATE chemdb.tables SET version=version||'-features' WHERE created_at=$1", stamp)
	require.NoError(t, err)
	require.NoError(t, store.BuildStructureIndex(ctx))
	version, err = reader.ActiveTableVersion(nil)
	require.NoError(t, err)
	allValues := append([]string{}, featureValues...)
	allValues = append(allValues, "O")
	for n := 1; n <= 140; n++ {
		allValues = append(allValues, strings.Repeat("C", n))
	}
	reference, err := chemistry.NewIndex(allValues)
	require.NoError(t, err)
	defer reference.Close()
	for _, pattern := range []string{"CO", "C=C", "O[CH3]", featureValues[6], featureValues[7]} {
		for mode := 0; mode < 8; mode++ {
			opts := chemistry.Options{BondOrder: mode&1 != 0, AllowHeteroAtoms: mode&2 != 0, Stereochemistry: mode&4 != 0}
			expected, err := reference.Search(ctx, pattern, opts, 1000)
			require.NoError(t, err)
			actual, err := store.searchStructures(ctx, pattern, []string{"smiles"}, 1000, opts, false, table.TableData)
			require.NoError(t, err)
			values := []string{}
			for _, entry := range actual {
				values = append(values, entry.Value)
			}
			require.ElementsMatch(t, expected, values, "pattern=%s mode=%d", pattern, mode)
		}
	}
	for _, tc := range []struct {
		query, rejected string
		opts            chemistry.Options
	}{
		{"CO", "CN", chemistry.Options{AllowHeteroAtoms: true}},
		{"C=C", "CC", chemistry.Options{}},
	} {
		fp, err := chemistry.QueryFingerprint(ctx, tc.query, tc.opts)
		require.NoError(t, err)
		require.True(t, fp.Screenable)
		var admitted bool
		field := fmt.Sprintf("fp%d", chemistry.FingerprintMode(tc.opts))
		err = db.QueryRow("SELECT EXISTS(SELECT 1 FROM chemdb.structure_candidates WHERE dataset=$1 AND column_name='smiles' AND smiles=$2 AND (NOT screenable OR "+field+" @> $3::integer[]))", table.TableData, tc.rejected, pq.Array(fp.Modes[chemistry.FingerprintMode(tc.opts)])).Scan(&admitted)
		require.NoError(t, err)
		require.False(t, admitted, "explicit constraint was lost: %s versus %s", tc.query, tc.rejected)
	}

	// Empty datasets still validate a SMILES pattern instead of silently accepting it.
	_, err = db.Exec("DELETE FROM " + mustPGTable(t, table.TableData))
	require.NoError(t, err)
	staleVersion = version
	_, err = db.Exec(`UPDATE chemdb.tables SET version=version||'-changed' WHERE is_active`)
	require.NoError(t, err)
	_, err = reader.FetchSearchData(nil, staleVersion, "smiles SUBSTRUCTURE 'C'", "id")
	require.ErrorContains(t, err, "active dataset changed")
	version, err = reader.ActiveTableVersion(nil)
	require.NoError(t, err)
	_, err = reader.FetchSearchData(nil, version, "smiles SUBSTRUCTURE 'C1bad'", "id")
	require.ErrorIs(t, err, chemistry.ErrInvalidSMILES)
	// A changed generation also recovers through the ordinary cold-search path
	// in the original process, including after earlier failed replacements.
	dataset, _, revision, err = store.structureVersion(ctx)
	require.NoError(t, err)
	require.ErrorIs(t, store.ensureStructureIndex(ctx, dataset, revision), chemistry.ErrBusy)
	require.Eventually(t, func() bool {
		return store.ensureStructureIndex(ctx, dataset, revision) == nil
	}, 20*time.Second, 20*time.Millisecond)
	rows, err := reader.FetchSearchData(nil, version, "smiles SUBSTRUCTURE 'C'", "id")
	require.NoError(t, err)
	require.Empty(t, rows)

	// Reimport publishes a different physical dataset. The existing reader must
	// resolve its new generation and return only the replacement's observations.
	replacement := *table
	replacement.Timestamp = stamp.Add(time.Second)
	replacement.TableData += "_replacement"
	t.Cleanup(func() {
		_, cleanupErr := db.Exec(`DELETE FROM chemdb.tables WHERE created_at=$1`, replacement.Timestamp)
		require.NoError(t, cleanupErr)
		_, cleanupErr = db.Exec("DROP TABLE IF EXISTS " + mustPGTable(t, replacement.TableData))
		require.NoError(t, cleanupErr)
	})
	reserved, err = store.pgReserveTable(&replacement)
	require.NoError(t, err)
	require.True(t, reserved)
	require.NoError(t, store.pgCreateAndBatchInsert(replacement.TableData, []string{"id TEXT", "smiles TEXT", "species TEXT", "structures SET<TEXT>"}, []string{"id"}, [][]any{{"replacement", "CO", "new", []string{"CO"}}}))
	require.NoError(t, store.pgSetTableOk(&replacement))
	require.NoError(t, store.pgActivateTable(replacement.Timestamp))
	version, err = reader.ActiveTableVersion(nil)
	require.NoError(t, err)
	_, err = reader.FetchSearchData(nil, version, "smiles SUBSTRUCTURE 'CO'", "id")
	require.ErrorIs(t, err, chemistry.ErrBusy)
	require.Eventually(t, func() bool {
		rows, err = reader.FetchSearchData(nil, version, "smiles SUBSTRUCTURE 'CO'", "id")
		return err == nil
	}, 20*time.Second, 20*time.Millisecond)
	require.Len(t, rows, 1)
	require.Equal(t, "replacement", rows[0]["id"])
}
