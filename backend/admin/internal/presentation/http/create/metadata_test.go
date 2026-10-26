package create

import (
	"context"
	"encoding/json"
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
