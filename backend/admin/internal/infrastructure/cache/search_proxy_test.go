package cache_test

import (
	"testing"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	domainsearch "admin/internal/domain/search"
	"admin/internal/infrastructure/cache"
)

type stubSearchReader struct {
	version       domainsearch.TableVersion
	metadata      *domainsearch.MetadataResponse
	searchData    []map[string]any
	metadataCalls int
	searchCalls   int
}

func (s *stubSearchReader) ActiveTableVersion(_ *fiber.Ctx) (domainsearch.TableVersion, error) {
	return s.version, nil
}

func (s *stubSearchReader) FetchMetadata(_ *fiber.Ctx) (*domainsearch.MetadataResponse, error) {
	s.metadataCalls++
	return s.metadata, nil
}

func (s *stubSearchReader) FetchSearchData(
	_ *fiber.Ctx,
	_ domainsearch.TableVersion,
	_, _ string,
) ([]map[string]any, error) {
	s.searchCalls++
	return s.searchData, nil
}

func TestSearchReaderProxyMetadataCachePositive(t *testing.T) {
	version := domainsearch.TableVersion{
		Timestamp: time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC),
		Version:   "v2",
		TableData: "chemdb.data_test",
	}
	inner := &stubSearchReader{
		version: version,
		metadata: &domainsearch.MetadataResponse{
			Metadata:       []domainsearch.ColumnMeta{{Column: "name", DataType: "text"}},
			TableTimestamp: version.Timestamp,
		},
	}
	proxy := cache.NewSearchReaderProxy(inner, time.Hour)

	first, err := proxy.FetchMetadata(nil)
	require.NoError(t, err)
	second, err := proxy.FetchMetadata(nil)
	require.NoError(t, err)

	assert.Equal(t, 1, inner.metadataCalls)
	assert.Equal(t, first, second)
}

func TestSearchReaderProxySearchCachePositive(t *testing.T) {
	version := domainsearch.TableVersion{
		Timestamp: time.Date(2026, 2, 3, 4, 5, 6, 0, time.UTC),
		Version:   "v2",
		TableData: "chemdb.data_test",
	}
	inner := &stubSearchReader{
		version:    version,
		searchData: []map[string]any{{"name": "alice"}},
	}
	proxy := cache.NewSearchReaderProxy(inner, time.Hour)

	_, err := proxy.FetchSearchData(nil, version, "name = 'alice'", "name")
	require.NoError(t, err)
	_, err = proxy.FetchSearchData(nil, version, "name = 'alice'", "name")
	require.NoError(t, err)

	assert.Equal(t, 1, inner.searchCalls)
}

func TestSearchReaderProxyIgnoresSelectColumnOrder(t *testing.T) {
	version := domainsearch.TableVersion{
		Timestamp: time.Date(2026, 2, 4, 0, 0, 0, 0, time.UTC),
		Version:   "v2",
		TableData: "chemdb.data_test",
	}
	inner := &stubSearchReader{
		version:    version,
		searchData: []map[string]any{{"name": "alice", "surname": "x"}},
	}
	proxy := cache.NewSearchReaderProxy(inner, time.Hour)

	_, err := proxy.FetchSearchData(nil, version, "name = 'alice'", "name, surname")
	require.NoError(t, err)
	_, err = proxy.FetchSearchData(nil, version, "name = 'alice'", "surname, name")
	require.NoError(t, err)

	assert.Equal(t, 1, inner.searchCalls)
}

func TestSearchReaderProxySwitchBackAndForthPreservesCache(t *testing.T) {
	versionA := domainsearch.TableVersion{
		Timestamp: time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC),
		Version:   "v2",
		TableData: "chemdb.data_a",
	}
	versionB := domainsearch.TableVersion{
		Timestamp: time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC),
		Version:   "v2",
		TableData: "chemdb.data_b",
	}

	inner := &stubSearchReader{
		version: versionA,
		metadata: &domainsearch.MetadataResponse{
			Metadata:       []domainsearch.ColumnMeta{{Column: "name", DataType: "text"}},
			TableTimestamp: versionA.Timestamp,
		},
	}
	proxy := cache.NewSearchReaderProxy(inner, time.Hour)

	_, err := proxy.FetchMetadata(nil)
	require.NoError(t, err)

	inner.version = versionB
	inner.metadata = &domainsearch.MetadataResponse{
		Metadata:       []domainsearch.ColumnMeta{{Column: "id", DataType: "text", PrimaryKey: true}},
		TableTimestamp: versionB.Timestamp,
	}
	resultB, err := proxy.FetchMetadata(nil)
	require.NoError(t, err)
	assert.Equal(t, "id", resultB.Metadata[0].Column)

	inner.version = versionA
	resultA, err := proxy.FetchMetadata(nil)
	require.NoError(t, err)
	assert.Equal(t, "name", resultA.Metadata[0].Column)
	assert.Equal(t, 2, inner.metadataCalls)
}

func TestSearchReaderProxyObservesMetadataRepinWithoutLocalRefresh(t *testing.T) {
	version := domainsearch.TableVersion{Timestamp: time.Now(), Version: "v2", TableData: "chemdb.data", MetadataVersion: 1}
	inner := &stubSearchReader{
		version:    version,
		metadata:   &domainsearch.MetadataResponse{Metadata: []domainsearch.ColumnMeta{{Column: "name", Name: "Original"}}},
		searchData: []map[string]any{{"name": "original"}},
	}
	proxy := cache.NewSearchReaderProxy(inner, time.Hour)
	_, err := proxy.FetchMetadata(nil)
	require.NoError(t, err)
	_, err = proxy.FetchSearchData(nil, version, "", "name")
	require.NoError(t, err)

	// Another replica applies metadata without changing the scientific dataset.
	inner.version.MetadataVersion = 2
	inner.metadata = &domainsearch.MetadataResponse{Metadata: []domainsearch.ColumnMeta{{Column: "name", Name: "Updated"}}}
	inner.searchData = []map[string]any{{"name": "updated"}}
	_, err = proxy.FetchSearchData(nil, version, "", "name")
	require.ErrorContains(t, err, "active dataset changed")
	updated, err := proxy.FetchMetadata(nil)
	require.NoError(t, err)
	require.Equal(t, "Updated", updated.Metadata[0].Name)
	active, err := proxy.ActiveTableVersion(nil)
	require.NoError(t, err)
	require.Equal(t, int64(2), active.MetadataVersion)
	rows, err := proxy.FetchSearchData(nil, active, "", "name")
	require.NoError(t, err)
	require.Equal(t, "updated", rows[0]["name"])
	require.Equal(t, 2, inner.metadataCalls)
	require.Equal(t, 2, inner.searchCalls)
}

func TestSearchReaderProxyDifferentTableVersionUsesDifferentCacheKey(t *testing.T) {
	ts := time.Date(2026, 4, 5, 6, 7, 8, 0, time.UTC)
	versionA := domainsearch.TableVersion{Timestamp: ts, Version: "v2", TableData: "chemdb.data_a"}
	versionB := domainsearch.TableVersion{Timestamp: ts.Add(time.Hour), Version: "v2", TableData: "chemdb.data_b"}

	inner := &stubSearchReader{
		version: versionA,
		metadata: &domainsearch.MetadataResponse{
			Metadata:       []domainsearch.ColumnMeta{{Column: "name", DataType: "text"}},
			TableTimestamp: ts,
		},
	}
	proxy := cache.NewSearchReaderProxy(inner, time.Hour)

	_, err := proxy.FetchMetadata(nil)
	require.NoError(t, err)

	inner.version = versionB
	inner.metadata = &domainsearch.MetadataResponse{
		Metadata:       []domainsearch.ColumnMeta{{Column: "id", DataType: "text", PrimaryKey: true}},
		TableTimestamp: ts.Add(time.Hour),
	}
	updated, err := proxy.FetchMetadata(nil)
	require.NoError(t, err)

	assert.Equal(t, 2, inner.metadataCalls)
	assert.Equal(t, "id", updated.Metadata[0].Column)
}

func TestSearchReaderProxyTTLExpiresNegative(t *testing.T) {
	version := domainsearch.TableVersion{
		Timestamp: time.Date(2026, 5, 1, 0, 0, 0, 0, time.UTC),
		Version:   "v2",
		TableData: "chemdb.data_test",
	}
	inner := &stubSearchReader{
		version: version,
		metadata: &domainsearch.MetadataResponse{
			Metadata:       []domainsearch.ColumnMeta{{Column: "name", DataType: "text"}},
			TableTimestamp: version.Timestamp,
		},
	}
	proxy := cache.NewSearchReaderProxy(inner, 20*time.Millisecond)

	_, err := proxy.FetchMetadata(nil)
	require.NoError(t, err)

	time.Sleep(30 * time.Millisecond)

	_, err = proxy.FetchMetadata(nil)
	require.NoError(t, err)
	assert.Equal(t, 2, inner.metadataCalls)
}

func TestSearchReaderProxyRefreshActiveVersionPositive(t *testing.T) {
	version := domainsearch.TableVersion{
		Timestamp: time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC),
		Version:   "v2",
		TableData: "chemdb.data_test",
	}
	inner := &stubSearchReader{version: version}
	proxy := cache.NewSearchReaderProxy(inner, time.Hour)

	err := proxy.RefreshActiveVersion(nil)
	require.NoError(t, err)

	got, err := proxy.ActiveTableVersion(nil)
	require.NoError(t, err)
	assert.Equal(t, version, got)
}
