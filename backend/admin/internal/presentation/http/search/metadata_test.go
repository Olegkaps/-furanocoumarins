package search

import (
	"encoding/json"
	"errors"
	"io"
	"net/http/httptest"
	"testing"
	"time"

	"admin/internal/app"
	appsearch "admin/internal/application/search"
	domainsearch "admin/internal/domain/search"
	"admin/settings"
	"github.com/gofiber/fiber/v2"
	"github.com/gofiber/fiber/v2/middleware/cors"
	"github.com/stretchr/testify/require"
)

type metadataRevisionReader struct {
	version       domainsearch.TableVersion
	versionErr    error
	metadata      *domainsearch.MetadataResponse
	metadataCalls int
}

func (r *metadataRevisionReader) ActiveTableVersion(*fiber.Ctx) (domainsearch.TableVersion, error) {
	return r.version, r.versionErr
}

func (r *metadataRevisionReader) FetchMetadata(*fiber.Ctx) (*domainsearch.MetadataResponse, error) {
	r.metadataCalls++
	return r.metadata, nil
}

func (r *metadataRevisionReader) FetchSearchData(*fiber.Ctx, domainsearch.TableVersion, string, string) ([]map[string]any, error) {
	return nil, nil
}

func TestMetadataHTTPConditionalRevisionAcrossRepins(t *testing.T) {
	stamp := time.Date(2026, 10, 26, 1, 2, 3, 123456789, time.UTC)
	reader := &metadataRevisionReader{version: domainsearch.TableVersion{Timestamp: stamp, MetadataVersion: 3}}
	reader.metadata = &domainsearch.MetadataResponse{TableTimestamp: stamp, MetadataVersion: 3}
	server := fiber.New()
	server.Get("/metadata", NewHandler(&app.Container{Search: appsearch.NewService(reader, nil)}).GetCurrentMetadata)
	request := func(tag string, status int, pin int64) string {
		t.Helper()
		req := httptest.NewRequest("GET", "/metadata", nil)
		if tag != "" {
			req.Header.Set("If-None-Match", tag)
		}
		res, err := server.Test(req)
		require.NoError(t, err)
		defer res.Body.Close()
		require.Equal(t, status, res.StatusCode)
		body, err := io.ReadAll(res.Body)
		require.NoError(t, err)
		if status == fiber.StatusNotModified {
			require.Empty(t, body)
		} else if status == fiber.StatusOK {
			var data domainsearch.MetadataResponse
			require.NoError(t, json.Unmarshal(body, &data))
			require.Equal(t, pin, data.MetadataVersion)
			require.Equal(t, metadataETag(data.TableTimestamp, data.MetadataVersion), res.Header.Get("ETag"))
		}
		return res.Header.Get("ETag")
	}

	tag := request("", 200, 3)
	require.Equal(t, `"2026-10-26T01:02:03.123456789Z:3"`, tag)
	request(tag, 304, 3)
	require.Equal(t, 1, reader.metadataCalls, "an unchanged revision must not load cached metadata bodies or scientific rows")

	reader.version.MetadataVersion = 4
	reader.metadata = &domainsearch.MetadataResponse{TableTimestamp: stamp, MetadataVersion: 4}
	tag = request(tag, 200, 4)
	request(`"older", W/`+tag, 304, 4)
	require.Equal(t, 2, reader.metadataCalls)

	// A second publication between the fast identity read and the full fetch
	// must label the actual response body, rather than its earlier identity.
	reader.version.MetadataVersion = 5
	reader.metadata = &domainsearch.MetadataResponse{TableTimestamp: stamp, MetadataVersion: 6}
	request(tag, 200, 6)
	reader.versionErr = errors.New("database unavailable")
	request(metadataETag(stamp, 5), 500, 0)
}

func TestMetadataHTTPConditionalRequestCORS(t *testing.T) {
	server := fiber.New()
	server.Use(cors.New((settings.Config{AllowOrigin: "https://app.example"}).Cors()))
	reader := &metadataRevisionReader{metadata: &domainsearch.MetadataResponse{}}
	server.Get("/metadata", NewHandler(&app.Container{Search: appsearch.NewService(reader, nil)}).GetCurrentMetadata)
	req := httptest.NewRequest("OPTIONS", "/metadata", nil)
	req.Header.Set("Origin", "https://app.example")
	req.Header.Set("Access-Control-Request-Method", "GET")
	req.Header.Set("Access-Control-Request-Headers", "If-None-Match")
	res, err := server.Test(req)
	require.NoError(t, err)
	defer res.Body.Close()
	require.Equal(t, fiber.StatusNoContent, res.StatusCode)
	require.Contains(t, res.Header.Get("Access-Control-Allow-Headers"), "If-None-Match")

	req = httptest.NewRequest("GET", "/metadata", nil)
	req.Header.Set("Origin", "https://app.example")
	res, err = server.Test(req)
	require.NoError(t, err)
	defer res.Body.Close()
	require.Equal(t, fiber.StatusOK, res.StatusCode)
	require.Contains(t, res.Header.Get("Access-Control-Expose-Headers"), "ETag")
}
