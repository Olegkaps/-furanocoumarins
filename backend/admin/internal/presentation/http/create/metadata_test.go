package create

import (
	"admin/internal/app"
	infraauth "admin/internal/infrastructure/authmaster"
	"bytes"
	"context"
	"encoding/json"
	"github.com/DATA-DOG/go-sqlmock"
	"net/http/httptest"
	"strings"
	"testing"

	"admin/internal/infrastructure/persistence/cassandra"
	"admin/internal/pkg/metadata"
	"github.com/gofiber/fiber/v2"
	"github.com/stretchr/testify/require"
)

func TestLatestMetadataReturnsStoredCanonicalPresentation(t *testing.T) {
	var document metadata.Document
	require.NoError(t, json.Unmarshal([]byte(`{"schema_version":2,"importable":true,"sheets":[{"name":"main","source_sheets":["Main"],"columns":[{"name":"value","data_type":"text","search":{"apply":true,"order":1},"show_in_results":{"apply":true,"order":1}}]},{"name":"classification","source_sheets":["Species"],"columns":[{"name":"speciesid","data_type":"text","primary_key":true}]}]}`), &document))
	document = document.NormalizePresentation()
	h := &Handler{latestMetadata: func(context.Context) (cassandra.MetadataVersion, error) {
		return cassandra.MetadataVersion{Version: 8, Document: document, Published: true}, nil
	}}
	application := fiber.New()
	application.Get("/latest", h.LatestMetadata)
	application.Post("/validate", h.ValidateMetadata)
	response, err := application.Test(httptest.NewRequest("GET", "/latest", nil))
	require.NoError(t, err)
	defer response.Body.Close()
	var payload struct {
		Version  int64           `json:"version"`
		Document json.RawMessage `json:"document"`
	}
	require.NoError(t, json.NewDecoder(response.Body).Decode(&payload))
	require.EqualValues(t, 8, payload.Version, "reading a definition retains its immutable version identity")
	require.Contains(t, string(payload.Document), `"search":{"apply":true,"order":1}`)
	require.NotContains(t, string(payload.Document), "result_order")

	for _, body := range []string{string(payload.Document), strings.Replace(string(payload.Document), `"search":{"apply":true,"order":1}`, `"search":true`, 1)} {
		request := httptest.NewRequest("POST", "/validate", strings.NewReader(`{"document":`+body+`}`))
		request.Header.Set("Content-Type", "application/json")
		validated, err := application.Test(request)
		require.NoError(t, err)
		if body == string(payload.Document) {
			require.Equal(t, 200, validated.StatusCode)
		} else {
			require.Equal(t, 400, validated.StatusCode)
		}
		validated.Body.Close()
	}
}

func TestMetadataApplyCheckRequiresDraftAndReportsNoActiveDataset(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	h := NewHandler(&app.Container{Cassandra: cassandra.NewPostgresStore(db)})
	application := fiber.New()
	application.Post("/check", h.CheckMetadataApply)
	document := (metadata.Document{SchemaVersion: 2, Importable: true, Sheets: []metadata.Sheet{
		{Name: "main", SourceSheets: []string{"Main"}, Columns: []metadata.Column{{Name: "value", DataType: "text"}}},
		{Name: "classification", SourceSheets: []string{"Species"}, Columns: []metadata.Column{{Name: "speciesid", DataType: "text", PrimaryKey: true}}},
	}}).NormalizePresentation()
	raw, err := json.Marshal(map[string]any{"document": document})
	require.NoError(t, err)
	mock.ExpectBegin()
	mock.ExpectQuery("SELECT t.created_at,t.name,t.table_meta,t.table_data,t.table_species,t.metadata_version,v.document").WillReturnRows(sqlmock.NewRows([]string{"created_at", "name", "table_meta", "table_data", "table_species", "metadata_version", "document"}))
	mock.ExpectRollback()
	response, err := application.Test(httptest.NewRequest("POST", "/check", bytes.NewReader(raw)))
	require.NoError(t, err)
	require.Equal(t, 200, response.StatusCode)
	var check cassandra.MetadataApplyCheck
	require.NoError(t, json.NewDecoder(response.Body).Decode(&check))
	response.Body.Close()
	require.False(t, check.CanApply)
	require.Nil(t, check.ActiveTable)
	require.NotEmpty(t, check.Reasons)
	for _, body := range []string{`{"document":null}`, `{"document":{},"typo":true}`, string(raw) + ` {}`} {
		response, err := application.Test(httptest.NewRequest("POST", "/check", strings.NewReader(body)))
		require.NoError(t, err)
		require.Equal(t, 400, response.StatusCode)
		response.Body.Close()
	}
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestMetadataApplyPublicationConflictDoesNotPublish(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	h := NewHandler(&app.Container{Cassandra: cassandra.NewPostgresStore(db)})
	application := fiber.New()
	application.Use(func(c *fiber.Ctx) error {
		email := "admin@example.test"
		c.Locals("auth-master-user", infraauth.User{Email: &email})
		return c.Next()
	})
	application.Post("/save", h.SaveMetadata)
	document := (metadata.Document{SchemaVersion: 2, Importable: true, Sheets: []metadata.Sheet{
		{Name: "main", SourceSheets: []string{"Main"}, Columns: []metadata.Column{{Name: "value", DataType: "text"}}},
		{Name: "classification", SourceSheets: []string{"Species"}, Columns: []metadata.Column{{Name: "speciesid", DataType: "text", PrimaryKey: true}}},
	}}).NormalizePresentation()
	raw, err := json.Marshal(map[string]any{"document": document, "base_version": 0, "apply": true})
	require.NoError(t, err)
	mock.ExpectBegin()
	mock.ExpectExec(`SELECT pg_advisory_xact_lock\(684321090\)`).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`SELECT pg_advisory_xact_lock\(\$1\)`).WithArgs(int64(684321091)).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`SELECT COALESCE\(MAX\(version\),0\)`).WillReturnRows(sqlmock.NewRows([]string{"version"}).AddRow(0))
	mock.ExpectQuery("SELECT t.created_at,t.name,t.table_meta,t.table_data,t.table_species,t.metadata_version,v.document").WillReturnRows(sqlmock.NewRows([]string{"created_at", "name", "table_meta", "table_data", "table_species", "metadata_version", "document"}))
	mock.ExpectRollback()
	response, err := application.Test(httptest.NewRequest("POST", "/save", bytes.NewReader(raw)))
	require.NoError(t, err)
	defer response.Body.Close()
	require.Equal(t, 409, response.StatusCode)
	var payload struct {
		Compatibility cassandra.MetadataApplyCheck `json:"compatibility"`
	}
	require.NoError(t, json.NewDecoder(response.Body).Decode(&payload))
	require.False(t, payload.Compatibility.CanApply)
	require.NotEmpty(t, payload.Compatibility.Reasons)
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestMetadataValidationReturnsDocumentIssuePaths(t *testing.T) {
	h := &Handler{}
	application := fiber.New()
	application.Post("/validate", h.ValidateMetadata)
	document := (metadata.Document{SchemaVersion: 2, Importable: true, Sheets: []metadata.Sheet{
		{Name: "main", SourceSheets: []string{"Main"}, Columns: []metadata.Column{{Name: "bad name", DataType: "text", Domain: "wrong"}}},
		{Name: "classification", SourceSheets: []string{"Species"}, Columns: []metadata.Column{{Name: "speciesid", DataType: "text", PrimaryKey: true}}},
	}}).NormalizePresentation()
	raw, err := json.Marshal(map[string]any{"document": document})
	require.NoError(t, err)
	response, err := application.Test(httptest.NewRequest("POST", "/validate", bytes.NewReader(raw)))
	require.NoError(t, err)
	defer response.Body.Close()
	require.Equal(t, 400, response.StatusCode)
	var payload struct {
		Error  string                     `json:"error"`
		Issues []metadata.ValidationIssue `json:"issues"`
	}
	require.NoError(t, json.NewDecoder(response.Body).Decode(&payload))
	require.NotEmpty(t, payload.Error)
	require.Len(t, payload.Issues, 2)
	require.Equal(t, []any{"sheets", float64(0), "columns", float64(0), "name"}, payload.Issues[0].Path)
	require.Equal(t, []any{"sheets", float64(0), "columns", float64(0), "domain"}, payload.Issues[1].Path)
}
