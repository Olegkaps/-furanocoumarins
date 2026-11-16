package pages

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gofiber/fiber/v2"
	"github.com/lib/pq"
	"github.com/stretchr/testify/require"

	"admin/internal/app"
	"admin/internal/infrastructure/persistence/cassandra"
)

func TestPageStatusUsesOnePostgresQueryWithoutObjectStorage(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	names := []string{"chemical:42", "C[C@H](O)C", "missing", "empty-key"}
	mock.ExpectQuery(regexp.QuoteMeta(`SELECT name FROM chemdb.pages WHERE name=ANY($1) AND url<>''`)).
		WithArgs(pq.Array(names)).
		WillReturnRows(sqlmock.NewRows([]string{"name"}).AddRow("chemical:42").AddRow("C[C@H](O)C"))

	// No Persistence/S3 client is configured: this endpoint must need only PG.
	handler := NewHandler(&app.Container{Cassandra: cassandra.NewPostgresStore(db)})
	server := fiber.New()
	server.Post("/pages/status", handler.Status)
	request := httptest.NewRequest("POST", "/pages/status", strings.NewReader(`{"names":["chemical:42","C[C@H](O)C","missing","empty-key"]}`))
	result, err := server.Test(request)
	require.NoError(t, err)
	defer result.Body.Close()
	require.Equal(t, 200, result.StatusCode)

	var body struct {
		Exists map[string]bool `json:"exists"`
	}
	require.NoError(t, json.NewDecoder(result.Body).Decode(&body))
	require.Equal(t, map[string]bool{"chemical:42": true, "C[C@H](O)C": true, "missing": false, "empty-key": false}, body.Exists)
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestPageStatusRejectsMalformedJSONAndReportsDatabaseFailure(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	handler := NewHandler(&app.Container{Cassandra: cassandra.NewPostgresStore(db)})
	server := fiber.New()
	server.Post("/pages/status", handler.Status)

	result, err := server.Test(httptest.NewRequest("POST", "/pages/status", strings.NewReader(`{"names":42}`)))
	require.NoError(t, err)
	result.Body.Close()
	require.Equal(t, 400, result.StatusCode)

	mock.ExpectQuery("SELECT name FROM chemdb.pages").WillReturnError(errors.New("database unavailable"))
	result, err = server.Test(httptest.NewRequest("POST", "/pages/status", strings.NewReader(`{"names":["chemical:42"]}`)))
	require.NoError(t, err)
	result.Body.Close()
	require.Equal(t, 500, result.StatusCode)
	require.NoError(t, mock.ExpectationsWereMet())
}
