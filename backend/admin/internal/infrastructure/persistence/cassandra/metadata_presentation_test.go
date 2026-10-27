package cassandra

import (
	"encoding/json"
	"regexp"
	"testing"
	"time"

	"admin/internal/pkg/metadata"
	"github.com/DATA-DOG/go-sqlmock"
	"github.com/stretchr/testify/require"
)

func TestSearchMetadataUsesPinnedPresentationAndIgnoresUnjoinedDefinitions(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	version := int64(7)
	document := `{"schema_version":2,"importable":true,"sheets":[{"name":"main","source_sheets":["Observations"],"columns":[{"name":"speciesid","data_type":"text"},{"name":"names","data_type":"text","search":{"apply":true,"order":9},"show_in_results":{"apply":true,"order":2}}]},{"name":"classification","source_sheets":["Species"],"columns":[{"name":"speciesid","data_type":"text","primary_key":true}]},{"name":"unused","source_sheets":["Unused"],"columns":[{"name":"names","data_type":"text","search":{"apply":false,"order":3},"hidden":true}]}]}`
	mock.ExpectQuery(`SELECT created_at,name,version,table_meta,table_data,table_species,is_ok,is_active,metadata_version FROM chemdb.tables WHERE is_active AND is_ok`).WillReturnRows(sqlmock.NewRows([]string{"created_at", "name", "version", "table_meta", "table_data", "table_species", "is_ok", "is_active", "metadata_version"}).AddRow(time.Now(), "dataset", "v2", "chemdb.meta", "chemdb.data", "chemdb.species", true, true, version))
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT "column", type, description, show_name FROM "chemdb"."meta"`)).WillReturnRows(sqlmock.NewRows([]string{"column", "type", "description", "show_name"}).AddRow("names", `{"name":"names","data_type":"text"}`, "", "Names").AddRow("speciesid", `{"name":"speciesid","data_type":"text","domain":"species","primary_key":true}`, "", "ID"))
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT document FROM chemdb.metadata_versions WHERE version=$1`)).WithArgs(version).WillReturnRows(sqlmock.NewRows([]string{"document"}).AddRow(document))
	result, err := NewSearchReader(NewPostgresStore(db)).FetchMetadata(nil)
	require.NoError(t, err)
	require.Equal(t, version, result.MetadataVersion)
	require.Equal(t, version, result.TableVersion.MetadataVersion)
	require.Equal(t, "speciesid", result.Metadata[0].Column, "ties follow source metadata order, not database row order")
	var found bool
	for _, column := range result.Metadata {
		if column.Column == "names" {
			found = true
			require.Equal(t, metadata.Presentation{Apply: true, Order: 9}, column.Search)
			require.Equal(t, metadata.Presentation{Apply: true, Order: 2}, column.ShowInResults)
			require.False(t, column.Hidden, "unjoined sheets must not override public settings")
		}
	}
	require.True(t, found)
	require.NoError(t, mock.ExpectationsWereMet(), "runtime must read the pinned version rather than latest")
}

func TestCatalogStructuredPresentationHasCompleteOrderedObjects(t *testing.T) {
	columns, err := parseCatalogColumns(`[
  {
    "name": "names",
    "label": "Names",
    "data_type": "text",
    "domain": "chemical",
    "search": { "apply": true, "order": 1 },
    "show_in_results": { "apply": true, "order": 5 },
    "show_on_chemical_page": { "apply": true, "order": 1 },
    "show_on_species_page": { "apply": false, "order": 1 }
  },
  {
    "name": "hidden",
    "data_type": "text",
    "hidden": true,
    "show_on_species_page": { "apply": false, "order": 2 }
  }
]`)
	require.NoError(t, err)
	require.Equal(t, metadata.Presentation{Apply: true, Order: 1}, columns[0].Search)
	require.Equal(t, metadata.Presentation{Apply: true, Order: 5}, columns[0].ShowInResults)
	require.Equal(t, metadata.Presentation{Apply: true, Order: 1}, columns[0].ShowOnChemicalPage)
	require.Equal(t, metadata.Presentation{Order: 2}, columns[1].ShowOnSpeciesPage)
	require.True(t, columns[1].Hidden)
	raw, err := json.Marshal(columns)
	require.NoError(t, err)
	require.Contains(t, string(raw), `"show_on_species_page":{"apply":false,"order":2}`)
}
