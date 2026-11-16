package catalog

import (
	"admin/internal/chemistry"
	"admin/internal/infrastructure/persistence/cassandra"
	"github.com/DATA-DOG/go-sqlmock"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/stretchr/testify/require"

	"admin/internal/app"
)

func TestBoundedPositiveInt(t *testing.T) {
	for _, raw := range []string{"", "0", "101", "not-a-number"} {
		_, err := boundedPositiveInt(raw, 1, 100, "page_size")
		require.Error(t, err, raw)
	}
	value, err := boundedPositiveInt("24", 1, 100, "page_size")
	require.NoError(t, err)
	require.Equal(t, 24, value)
}

func TestListRejectsUnknownKindAndInvalidPagination(t *testing.T) {
	container, err := app.New(app.Options{EnvType: "TEST"})
	require.NoError(t, err)
	application := fiber.New()
	handler := NewHandler(container)
	application.Get("/catalog/:kind", handler.List)
	for _, path := range []string{"/catalog/unknown", "/catalog/species?page_size=101", "/catalog/chemicals?cursor=one&before=two", "/catalog/chemicals?cursor=%21"} {
		response, requestErr := application.Test(httptest.NewRequest(fiber.MethodGet, path, nil))
		require.NoError(t, requestErr)
		require.Equal(t, fiber.StatusBadRequest, response.StatusCode, path)
		require.NoError(t, response.Body.Close())
	}
}

func TestCountRejectsUnknownKindAndInvalidPageSize(t *testing.T) {
	container, err := app.New(app.Options{EnvType: "TEST"})
	require.NoError(t, err)
	application := fiber.New()
	handler := NewHandler(container)
	application.Get("/catalog/:kind/count", handler.Count)
	for _, path := range []string{"/catalog/unknown/count", "/catalog/species/count?page_size=101"} {
		response, requestErr := application.Test(httptest.NewRequest(fiber.MethodGet, path, nil))
		require.NoError(t, requestErr)
		require.Equal(t, fiber.StatusBadRequest, response.StatusCode, path)
		require.NoError(t, response.Body.Close())
	}
}

func TestListReportsLegacySourceCatalogUnavailable(t *testing.T) {
	container, err := app.New(app.Options{EnvType: "TEST"})
	require.NoError(t, err)
	application := fiber.New()
	application.Get("/catalog/:kind", NewHandler(container).List)
	response, err := application.Test(httptest.NewRequest(fiber.MethodGet, "/catalog/chemicals", nil))
	require.NoError(t, err)
	defer response.Body.Close()
	require.Equal(t, fiber.StatusConflict, response.StatusCode)
}

func TestGetByIDRejectsNonEntityCatalogsAndUsesTheIDPath(t *testing.T) {
	container, err := app.New(app.Options{EnvType: "TEST"})
	require.NoError(t, err)
	application := fiber.New()
	application.Get("/catalog/:kind/:id", NewHandler(container).Get)
	for _, path := range []string{"/catalog/publications/reference-1", "/catalog/unknown/record-1"} {
		response, requestErr := application.Test(httptest.NewRequest(fiber.MethodGet, path, nil))
		require.NoError(t, requestErr)
		require.Equal(t, fiber.StatusBadRequest, response.StatusCode, path)
		require.NoError(t, response.Body.Close())
	}
	response, requestErr := application.Test(httptest.NewRequest(fiber.MethodGet, "/catalog/chemicals/source-42", nil))
	require.NoError(t, requestErr)
	defer response.Body.Close()
	require.Equal(t, fiber.StatusConflict, response.StatusCode)
}

func TestFilteredCatalogRoutesForwardQueryAndReportPreparation(t *testing.T) {
	for _, suffix := range []string{"", "/count"} {
		t.Run(suffix, func(t *testing.T) {
			db, mock, err := sqlmock.New()
			require.NoError(t, err)
			defer db.Close()
			store := cassandra.NewPostgresStore(db)
			container, err := app.New(app.Options{EnvType: "TEST", CassandraStore: store})
			require.NoError(t, err)
			application := fiber.New()
			handler := NewHandler(container)
			application.Get("/catalog/:kind/count", handler.Count)
			application.Get("/catalog/:kind", handler.List)

			mock.ExpectQuery(`SELECT created_at,name,version`).WillReturnRows(sqlmock.NewRows([]string{"created", "name", "version", "meta", "data", "species", "ok", "active", "pin"}).AddRow(time.Now(), "Dataset", 1, "chemdb.meta", "chemdb.data", "chemdb.species", true, true, nil))
			mock.ExpectQuery(`SELECT to_regclass`).WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
			physical := cassandra.SourceTableName("chemdb.data", "structures")
			mock.ExpectQuery(`SELECT physical_table,entity_kind,primary_column,columns_json`).WillReturnRows(sqlmock.NewRows([]string{"physical", "kind", "primary", "columns", "order"}).AddRow(physical, "chemicals", "id", `[{"name":"id","data_type":"text","primary_key":true}]`, ""))
			mock.ExpectQuery(`SELECT table_data,table_meta`).WillReturnError(chemistry.ErrBusy)

			response, err := application.Test(httptest.NewRequest(fiber.MethodGet, "/catalog/chemicals"+suffix+"?q=Psoralen", nil))
			require.NoError(t, err)
			defer response.Body.Close()
			require.Equal(t, fiber.StatusServiceUnavailable, response.StatusCode)
			require.Equal(t, "1", response.Header.Get("Retry-After"))
			require.NoError(t, mock.ExpectationsWereMet())
		})
	}
}
