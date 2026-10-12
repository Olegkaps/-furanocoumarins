//go:build integration

package cassandra

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestSavedSearchIntegrationBackfillDedupAndExpiredQuotaRecovery(t *testing.T) {
	if os.Getenv("TEST_POSTGRES_DSN") == "" {
		t.Skip("requires explicit disposable TEST_POSTGRES_DSN")
	}
	db := postgresIntegrationDB(t)
	store := NewPostgresStore(db)
	ctx := context.Background()
	require.NoError(t, store.EnsureActivationSchema(ctx))
	t.Cleanup(func() { require.NoError(t, store.EnsureActivationSchema(ctx)) })

	suffix := time.Now().UTC().Format("20060102T150405.000000000")
	path := "/table"
	searchLegacy := "?query=integration-legacy-" + suffix
	searchA := "?query=integration-a-" + suffix
	searchB := "?query=integration-b-" + suffix
	hashLegacy := sha256.Sum256([]byte(path + "\x00" + searchLegacy))
	hashA := sha256.Sum256([]byte(path + "\x00" + searchA))
	hashB := sha256.Sum256([]byte(path + "\x00" + searchB))
	t.Cleanup(func() {
		_, err := db.Exec(`DELETE FROM chemdb.saved_searches WHERE state_hash=$1 OR state_hash=$2 OR state_hash=$3`, hashLegacy[:], hashA[:], hashB[:])
		require.NoError(t, err)
		_, err = db.Exec(`UPDATE chemdb.saved_search_usage SET active_bytes=(
 SELECT COALESCE(sum(octet_length(path)+octet_length(search)+512),0)
 FROM chemdb.saved_searches
) WHERE id`)
		require.NoError(t, err)
	})

	// Reproduce the intermediate deployment that already had a live-byte row
	// but did not record which fixed-overhead version produced it.
	_, err := db.Exec(`INSERT INTO chemdb.saved_searches(id,state_hash,path,search,expires_at)
VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP+INTERVAL '1 day')`, "integration-legacy-"+suffix, hashLegacy[:], path, searchLegacy)
	require.NoError(t, err)
	_, err = db.Exec(`ALTER TABLE chemdb.saved_search_usage DROP COLUMN record_overhead_bytes`)
	require.NoError(t, err)
	_, err = db.Exec(`UPDATE chemdb.saved_search_usage SET active_bytes=(
 SELECT COALESCE(sum(octet_length(path)+octet_length(search)+128),0)
 FROM chemdb.saved_searches
) WHERE id`)
	require.NoError(t, err)
	require.NoError(t, store.EnsureActivationSchema(ctx))
	requireSavedSearchUsageMatchesRows(t, db)
	var overhead int64
	require.NoError(t, db.QueryRow(`SELECT record_overhead_bytes FROM chemdb.saved_search_usage WHERE id`).Scan(&overhead))
	require.Equal(t, int64(savedSearchRecordBytes), overhead)
	var migratedUsage int64
	require.NoError(t, db.QueryRow(`SELECT active_bytes FROM chemdb.saved_search_usage WHERE id`).Scan(&migratedUsage))
	require.GreaterOrEqual(t, migratedUsage, int64(len(path)+len(searchLegacy))+savedSearchRecordBytes)

	// Simulate upgrading a database that already has saved links but no usage
	// ledger. Schema initialization must backfill without changing those links.
	_, err = db.Exec(`DELETE FROM chemdb.saved_searches WHERE state_hash=$1`, hashLegacy[:])
	require.NoError(t, err)
	require.NoError(t, execSavedSearchIntegration(db, `DELETE FROM chemdb.saved_search_usage`))
	originalExpiry := time.Now().UTC().Add(30 * 24 * time.Hour).Truncate(time.Microsecond)
	_, err = db.Exec(`INSERT INTO chemdb.saved_searches(id,state_hash,path,search,expires_at)
VALUES($1,$2,$3,$4,$5)`, "integration-a-"+suffix, hashA[:], path, searchA, originalExpiry)
	require.NoError(t, err)
	require.NoError(t, store.EnsureActivationSchema(ctx))
	requireSavedSearchUsageMatchesRows(t, db)

	var usageBefore int64
	require.NoError(t, db.QueryRow(`SELECT active_bytes FROM chemdb.saved_search_usage WHERE id`).Scan(&usageBefore))
	deduplicated, err := store.CreateSavedSearch(ctx, path, searchA, usageBefore+1)
	require.NoError(t, err)
	require.Equal(t, "integration-a-"+suffix, deduplicated.ID)
	require.True(t, deduplicated.ExpiresAt.Equal(originalExpiry))
	var usageAfterDedup int64
	require.NoError(t, db.QueryRow(`SELECT active_bytes FROM chemdb.saved_search_usage WHERE id`).Scan(&usageAfterDedup))
	require.Equal(t, usageBefore, usageAfterDedup)

	_, err = db.Exec(`UPDATE chemdb.saved_searches SET expires_at=CURRENT_TIMESTAMP-INTERVAL '1 second' WHERE state_hash=$1`, hashA[:])
	require.NoError(t, err)
	chargeA := int64(len(path)+len(searchA)) + savedSearchRecordBytes
	chargeB := int64(len(path)+len(searchB)) + savedSearchRecordBytes
	limitAfterCleanup := usageBefore - chargeA + chargeB
	created, err := store.CreateSavedSearch(ctx, path, searchB, limitAfterCleanup)
	require.NoError(t, err)
	require.NotEmpty(t, created.ID)
	_, err = store.GetSavedSearch(ctx, "integration-a-"+suffix)
	require.ErrorIs(t, err, sql.ErrNoRows)
	requireSavedSearchUsageMatchesRows(t, db)
}

func execSavedSearchIntegration(db *sql.DB, query string) error {
	_, err := db.Exec(query)
	return err
}

func requireSavedSearchUsageMatchesRows(t *testing.T, db *sql.DB) {
	t.Helper()
	var actual, expected int64
	require.NoError(t, db.QueryRow(`SELECT active_bytes FROM chemdb.saved_search_usage WHERE id`).Scan(&actual))
	require.NoError(t, db.QueryRow(`SELECT COALESCE(sum(octet_length(path)+octet_length(search)+512),0) FROM chemdb.saved_searches`).Scan(&expected))
	require.Equal(t, expected, actual)
}
