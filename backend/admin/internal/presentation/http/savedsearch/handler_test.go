package savedsearch_test

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gofiber/fiber/v2"
	"github.com/stretchr/testify/require"

	"admin/internal/app"
	"admin/internal/infrastructure/persistence/cassandra"
	presentation "admin/internal/presentation/http"
)

func TestSavedSearchRoutesArePublicAndDurable(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	expiresAt := time.Date(2028, 4, 12, 10, 0, 0, 0, time.UTC)
	search := "?query=" + strings.Repeat("%D0%A0", 800) + "&cmp_hidden=%5B%22x%22%5D&future=opaque"
	mock.ExpectBegin()
	mock.ExpectExec(`SELECT pg_advisory_xact_lock\(\$1\)`).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`WITH targets AS`).WillReturnRows(sqlmock.NewRows([]string{"bytes"}).AddRow(1024))
	mock.ExpectQuery(`UPDATE chemdb\.saved_search_usage`).WillReturnRows(sqlmock.NewRows([]string{"active_bytes"}).AddRow(4096))
	mock.ExpectQuery(`SELECT id,expires_at\s+FROM chemdb\.saved_searches`).WillReturnError(sql.ErrNoRows)
	mock.ExpectQuery(`INSERT INTO chemdb\.saved_searches`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg(), "/tree", search).
		WillReturnRows(sqlmock.NewRows([]string{"expires_at"}).AddRow(expiresAt))
	mock.ExpectExec(`UPDATE chemdb\.saved_search_usage`).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()
	container, err := app.New(app.Options{EnvType: "TEST", CassandraStore: cassandra.NewPostgresStore(db)})
	require.NoError(t, err)
	application := presentation.NewApp(container)

	request := httptest.NewRequest(fiber.MethodPost, "/saved-searches", strings.NewReader(`{"path":"/tree","search":"`+search+`"}`))
	request.Header.Set("Content-Type", "application/json")
	created, err := application.Test(request)
	require.NoError(t, err)
	defer created.Body.Close()
	require.Equal(t, fiber.StatusCreated, created.StatusCode)
	var createdBody struct {
		ID        string    `json:"id"`
		ExpiresAt time.Time `json:"expires_at"`
	}
	require.NoError(t, json.NewDecoder(created.Body).Decode(&createdBody))
	require.Len(t, createdBody.ID, 24)
	require.Equal(t, expiresAt, createdBody.ExpiresAt)

	mock.ExpectQuery(`SELECT path,search,expires_at\s+FROM chemdb\.saved_searches`).
		WithArgs(createdBody.ID).
		WillReturnRows(sqlmock.NewRows([]string{"path", "search", "expires_at"}).AddRow("/tree", search, expiresAt))
	loaded, err := application.Test(httptest.NewRequest(fiber.MethodGet, "/saved-searches/"+createdBody.ID, nil))
	require.NoError(t, err)
	defer loaded.Body.Close()
	require.Equal(t, fiber.StatusOK, loaded.StatusCode)
	var loadedBody map[string]any
	require.NoError(t, json.NewDecoder(loaded.Body).Decode(&loadedBody))
	require.Equal(t, "/tree", loadedBody["path"])
	require.Equal(t, search, loadedBody["search"])
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestSavedSearchRejectsNonResultDestinations(t *testing.T) {
	container, err := app.New(app.Options{EnvType: "TEST"})
	require.NoError(t, err)
	application := presentation.NewApp(container)
	for _, body := range []string{
		`{"path":"https://example.test/table","search":"?query=x"}`,
		`{"path":"/admin","search":"?query=x"}`,
		`{"path":"/table","search":"https://example.test"}`,
	} {
		request := httptest.NewRequest(fiber.MethodPost, "/saved-searches", strings.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		response, err := application.Test(request)
		require.NoError(t, err)
		require.Equal(t, fiber.StatusBadRequest, response.StatusCode)
		require.NoError(t, response.Body.Close())
	}
}

func TestSavedSearchRejectsMalformedAndOversizedBodies(t *testing.T) {
	container, err := app.New(app.Options{EnvType: "TEST"})
	require.NoError(t, err)
	application := presentation.NewApp(container)
	for _, tc := range []struct {
		name, body string
		status     int
	}{
		{name: "malformed", body: `{`, status: fiber.StatusBadRequest},
		{name: "oversized", body: strings.Repeat(" ", 128*1024+1), status: fiber.StatusRequestEntityTooLarge},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest(fiber.MethodPost, "/saved-searches", strings.NewReader(tc.body))
			request.Header.Set("Content-Type", "application/json")
			response, err := application.Test(request)
			require.NoError(t, err)
			require.Equal(t, tc.status, response.StatusCode)
			require.NoError(t, response.Body.Close())
		})
	}
}

func TestExpiredSavedSearchIsUnavailable(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	mock.ExpectQuery(`SELECT path,search,expires_at\s+FROM chemdb\.saved_searches`).
		WithArgs("expired").WillReturnError(sql.ErrNoRows)
	container, err := app.New(app.Options{EnvType: "TEST", CassandraStore: cassandra.NewPostgresStore(db)})
	require.NoError(t, err)

	response, err := presentation.NewApp(container).Test(httptest.NewRequest(fiber.MethodGet, "/saved-searches/expired", nil))
	require.NoError(t, err)
	defer response.Body.Close()
	require.Equal(t, fiber.StatusNotFound, response.StatusCode)
	require.NoError(t, mock.ExpectationsWereMet())
}
