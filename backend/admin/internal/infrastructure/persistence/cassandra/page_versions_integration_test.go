//go:build integration

package cassandra

import (
	"context"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestPageVersionCompareAndSet(t *testing.T) {
	if os.Getenv("TEST_POSTGRES_DSN") == "" {
		t.Skip("requires an explicit disposable TEST_POSTGRES_DSN")
	}
	db := postgresIntegrationDB(t)
	store := NewPostgresStore(db)
	ctx := context.Background()
	require.NoError(t, store.EnsureActivationSchema(ctx))
	name := fmt.Sprintf("page-version-test-%d", time.Now().UnixNano())
	macro := "site-markdown-macros"
	_, err := db.ExecContext(ctx, `DELETE FROM chemdb.pages WHERE name=$1`, macro)
	require.NoError(t, err)
	t.Cleanup(func() { _, _ = db.ExecContext(ctx, `DELETE FROM chemdb.pages WHERE name IN ($1,$2)`, name, macro) })
	key, version, err := store.GetPageVersion(ctx, name)
	require.NoError(t, err)
	require.Empty(t, key)
	require.Equal(t, AbsentPageVersion, version)
	var wg sync.WaitGroup
	results := make(chan bool, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ok, _, e := store.CompareAndSetPage(ctx, name, fmt.Sprint(i), AbsentPageVersion, AbsentPageVersion, "", "")
			if e != nil {
				t.Error(e)
			}
			results <- ok
		}(i)
	}
	wg.Wait()
	close(results)
	successes := 0
	for ok := range results {
		if ok {
			successes++
		}
	}
	require.Equal(t, 1, successes)
	key, version, err = store.GetPageVersion(ctx, name)
	require.NoError(t, err)
	require.NotEmpty(t, key)
	require.NotEqual(t, AbsentPageVersion, version)
	ok, _, err := store.CompareAndSetPage(ctx, name, "stale page", AbsentPageVersion, AbsentPageVersion, "", "")
	require.NoError(t, err)
	require.False(t, ok)
	unchangedKey, unchangedVersion, err := store.GetPageVersion(ctx, name)
	require.NoError(t, err)
	require.Equal(t, key, unchangedKey)
	require.Equal(t, version, unchangedVersion)
	ok, _, err = store.CompareAndSetPage(ctx, macro, "macros", AbsentPageVersion, "", "", "")
	require.NoError(t, err)
	require.True(t, ok)
	ok, _, err = store.CompareAndSetPage(ctx, name, "stale", version, AbsentPageVersion, "", "")
	require.NoError(t, err)
	require.False(t, ok)

	source, target := name+"-source", name+"-target"
	t.Cleanup(func() { _, _ = db.ExecContext(ctx, `DELETE FROM chemdb.pages WHERE name IN ($1,$2)`, source, target) })
	_, macroVersion, err := store.GetPageVersion(ctx, macro)
	require.NoError(t, err)
	ok, sourceVersion, err := store.CompareAndSetPage(ctx, source, "first", AbsentPageVersion, macroVersion, "", "")
	require.NoError(t, err)
	require.True(t, ok)
	ok, _, err = store.CompareAndSetPage(ctx, source, "second", sourceVersion, macroVersion, "", "")
	require.NoError(t, err)
	require.True(t, ok)
	ok, _, err = store.CompareAndSetPage(ctx, target, "stale source", AbsentPageVersion, macroVersion, source, sourceVersion)
	require.NoError(t, err)
	require.False(t, ok)
}
