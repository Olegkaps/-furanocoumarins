package search_test

import (
	"testing"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	appsearch "admin/internal/application/search"
	domainsearch "admin/internal/domain/search"
	"admin/internal/pkg/metadata"
)

type stubReader struct {
	version       domainsearch.TableVersion
	metadata      *domainsearch.MetadataResponse
	searchData    []map[string]any
	metadataErr   error
	versionErr    error
	searchErr     error
	selectClause  string
	passedVersion domainsearch.TableVersion
	versionCalls  int
}

func (s *stubReader) ActiveTableVersion(_ *fiber.Ctx) (domainsearch.TableVersion, error) {
	s.versionCalls++
	return s.version, s.versionErr
}

func (s *stubReader) FetchMetadata(_ *fiber.Ctx) (*domainsearch.MetadataResponse, error) {
	return s.metadata, s.metadataErr
}

func (s *stubReader) FetchSearchData(
	_ *fiber.Ctx,
	version domainsearch.TableVersion,
	_ string, selectClause string,
) ([]map[string]any, error) {
	s.passedVersion = version
	s.selectClause = selectClause
	return s.searchData, s.searchErr
}

type stubActiveVersions struct {
	calls int
	err   error
}

func (s *stubActiveVersions) RefreshActiveVersion(_ *fiber.Ctx) error {
	s.calls++
	return s.err
}

func TestServiceGetMetadataPositive(t *testing.T) {
	ts := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	reader := &stubReader{
		metadata: &domainsearch.MetadataResponse{
			Metadata:       []domainsearch.ColumnMeta{{Column: "name", DataType: "text"}},
			TableTimestamp: ts,
		},
	}
	svc := appsearch.NewService(reader, nil)

	result, err := svc.GetMetadata(nil)
	require.NoError(t, err)
	assert.Equal(t, ts, result.TableTimestamp)
}

func TestServiceSearchPositive(t *testing.T) {
	ts := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	reader := &stubReader{
		version: domainsearch.TableVersion{Timestamp: ts, Version: "v2", TableData: "chemdb.data"},
		metadata: &domainsearch.MetadataResponse{
			Metadata: []domainsearch.ColumnMeta{
				{Column: "name", DataType: "text"},
			},
			TableTimestamp: ts,
		},
		searchData: []map[string]any{{"name": "alice"}},
	}
	svc := appsearch.NewService(reader, nil)

	result, err := svc.Search(nil, "name = 'alice'")
	require.NoError(t, err)
	assert.Len(t, result.Data, 1)
}

func TestServiceSearchNegativeInvalidQuery(t *testing.T) {
	reader := &stubReader{
		metadata: &domainsearch.MetadataResponse{
			Metadata: []domainsearch.ColumnMeta{{Column: "name", DataType: "text"}},
		},
	}
	svc := appsearch.NewService(reader, nil)

	_, err := svc.Search(nil, "name = 'x' OR 1=1")
	require.Error(t, err)
}

func TestServiceRefreshActiveTableVersionPositive(t *testing.T) {
	versions := &stubActiveVersions{}
	svc := appsearch.NewService(&stubReader{}, versions)
	require.NoError(t, svc.RefreshActiveTableVersion(nil))
	assert.Equal(t, 1, versions.calls)
}

func TestServiceRefreshActiveTableVersionWithoutRegistry(t *testing.T) {
	svc := appsearch.NewService(&stubReader{}, nil)
	require.NoError(t, svc.RefreshActiveTableVersion(nil))
}

func TestServiceRefreshActiveTableVersionPropagatesError(t *testing.T) {
	versions := &stubActiveVersions{err: assert.AnError}
	svc := appsearch.NewService(&stubReader{}, versions)
	require.ErrorIs(t, svc.RefreshActiveTableVersion(nil), assert.AnError)
	assert.Equal(t, 1, versions.calls)
}

func TestServiceSearchPropagatesReaderErrors(t *testing.T) {
	validMetadata := &domainsearch.MetadataResponse{
		Metadata: []domainsearch.ColumnMeta{{Column: "name", DataType: "text"}},
	}
	for _, test := range []struct {
		name   string
		reader *stubReader
	}{
		{name: "metadata", reader: &stubReader{metadataErr: assert.AnError}},
		{name: "active version", reader: &stubReader{metadata: validMetadata, versionErr: assert.AnError}},
		{name: "search data", reader: &stubReader{metadata: validMetadata, searchErr: assert.AnError}},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := appsearch.NewService(test.reader, nil).Search(nil, "name = 'alice'")
			require.ErrorIs(t, err, assert.AnError)
		})
	}
}

func TestServiceSearchRejectsMetadataWithoutVisibleColumns(t *testing.T) {
	reader := &stubReader{metadata: &domainsearch.MetadataResponse{
		Metadata: []domainsearch.ColumnMeta{{Column: "secret", DataType: "text", Hidden: true}},
	}}
	_, err := appsearch.NewService(reader, nil).Search(nil, "secret = 'alice'")
	require.EqualError(t, err, "no visible columns found in table metadata")
}

func TestServiceSearchIncludesHiddenEntityCountKey(t *testing.T) {
	reader := &stubReader{
		version: domainsearch.TableVersion{TableData: "chemdb.data"},
		metadata: &domainsearch.MetadataResponse{Metadata: []domainsearch.ColumnMeta{
			{Column: "species", DataType: "text"},
			{Column: "chemical_id", DataType: "text", Hidden: true, EntityCountKey: "chemical"},
		}},
		searchData: []map[string]any{{"species": "Angelica", "chemical_id": "c-1"}},
	}

	result, err := appsearch.NewService(reader, nil).Search(nil, "species = 'Angelica'")
	require.NoError(t, err)
	assert.Equal(t, "species, chemical_id, uuid", reader.selectClause)
	assert.Equal(t, "chemical", result.Metadata[1].EntityCountKey)
}

func TestServiceSearchUsesMetadataDatasetVersion(t *testing.T) {
	oldVersion := domainsearch.TableVersion{Timestamp: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), Version: "v1", TableData: "chemdb.old"}
	reader := &stubReader{
		version: domainsearch.TableVersion{Timestamp: oldVersion.Timestamp.Add(time.Second), Version: "v2", TableData: "chemdb.new"},
		metadata: &domainsearch.MetadataResponse{
			Metadata:     []domainsearch.ColumnMeta{{Column: "name", DataType: "text"}},
			TableVersion: oldVersion,
		},
		searchData: []map[string]any{{"name": "old dataset row"}},
	}

	_, err := appsearch.NewService(reader, nil).Search(nil, "name = 'old dataset row'")
	require.NoError(t, err)
	assert.Equal(t, oldVersion, reader.passedVersion)
	assert.Zero(t, reader.versionCalls)
}

func TestServiceSearchIncludesHiddenFactCommentAndObservationIdentity(t *testing.T) {
	for _, hidden := range []bool{false, true} {
		reader := &stubReader{
			version: domainsearch.TableVersion{TableData: "chemdb.data"},
			metadata: &domainsearch.MetadataResponse{Metadata: []domainsearch.ColumnMeta{
				{Column: "species", DataType: "text"},
				{Column: "note", DataType: "text", Hidden: hidden, FactComment: true},
				{Column: "unrelated", DataType: "text", Hidden: true},
			}},
			searchData: []map[string]any{{"uuid": "observation-1", "species": "Angelica", "note": "review needed"}},
		}

		result, err := appsearch.NewService(reader, nil).Search(nil, "species = 'Angelica'")
		require.NoError(t, err)
		assert.Equal(t, "species, note, uuid", reader.selectClause)
		assert.Equal(t, "observation-1", result.Data[0]["uuid"])
		assert.Equal(t, "review needed", result.Data[0]["note"])
	}
}

func TestColumnAlternativesOnlyForEmptySearch(t *testing.T) {
	reader := &stubReader{version: domainsearch.TableVersion{TableData: "table"}, metadata: &domainsearch.MetadataResponse{
		Metadata:     []domainsearch.ColumnMeta{{Column: "cid", DataType: "text"}, {Column: "planar", DataType: "text"}},
		ColumnGroups: []metadata.ColumnGroup{{Name: "identifiers", Columns: []string{"cid", "planar"}}},
	}}
	service := appsearch.NewService(reader, nil)
	empty, err := service.Search(nil, "cid = '42'")
	require.NoError(t, err)
	require.Equal(t, "planar = '42'", empty.ColumnAlternatives[0].Query)
	reader.searchData = []map[string]any{{"cid": "42"}}
	nonempty, err := service.Search(nil, "cid = '42'")
	require.NoError(t, err)
	require.Empty(t, nonempty.ColumnAlternatives)
}
