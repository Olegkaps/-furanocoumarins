package create_test

import (
	"testing"

	appcreate "admin/internal/application/create"
	"admin/internal/infrastructure/logging"
	"admin/internal/pkg/metadata"
	"github.com/stretchr/testify/require"
)

func TestStructuredSheetAppliesDefaultsSetsAndClassificationFallbacks(t *testing.T) {
	sheet := appcreate.NewVirtualSheet()
	sheet.ColumnNames = []string{"original", "accepted", "raw_tags", "tags", "species_id"}
	sheet.Definitions = []metadata.Column{
		{Name: "original", DataType: "text", Classification: &metadata.Classification{Level: 0}},
		{Name: "accepted", DataType: "text", Classification: &metadata.Classification{Level: 0, Tag: "powo"}},
		{Name: "raw_tags", DataType: "text"},
		{Name: "tags", DataType: "set", DefaultColumn: "raw_tags"},
		{Name: "species_id", DataType: "text", ExternalSheet: "classification"},
	}
	sheet.Rows = map[string][]any{"row": {"original name", "", "a b a", "", "sp-1"}}
	require.NoError(t, sheet.Postprocess())
	require.Equal(t, "original name", sheet.Rows["row"][1])
	require.Equal(t, map[string]struct{}{"a": {}, "b": {}}, sheet.Rows["row"][3])
	require.Equal(t, "tags SET<TEXT>", sheet.ColumnCassTypes[3])
	require.Equal(t, "classification", sheet.ArrangeOfExternals[4])
	require.NoError(t, sheet.Postprocess(), "repeat processing preserves the processed set")
}

func TestStructuredImportRejectsMissingExternalKeyBeforePersistence(t *testing.T) {
	file := fullImportWorkbook(t)
	defer file.Close()
	require.NoError(t, file.SetSheetRow("main", "A1", &[]any{"id", "cid"}))
	require.NoError(t, file.SetSheetRow("main", "A2", &[]any{"row", ""}))
	document := metadata.Document{SchemaVersion: 2, Importable: true, Sheets: []metadata.Sheet{
		{Name: "main", SourceSheets: []string{"main"}, Columns: []metadata.Column{{Name: "id", DataType: "text", PrimaryKey: true}, {Name: "cid", DataType: "text"}}},
		{Name: "classification", SourceSheets: []string{"classification"}, Columns: []metadata.Column{{Name: "cid", DataType: "text", PrimaryKey: true}, {Name: "species", DataType: "text"}}},
	}}
	importer := &mockImporter{}
	_, err := appcreate.ImportTableWithMetadata(&mockStore{imp: importer}, file, document, 42, "missing source", logging.Nop{})
	require.ErrorContains(t, err, "missing external key")
	require.Empty(t, importer.calls)
}

func TestStructuredImportIndexesSearchableSharedSourceKey(t *testing.T) {
	file := fullImportWorkbook(t)
	defer file.Close()
	require.NoError(t, file.SetSheetRow("main", "A1", &[]any{"cid", "name"}))
	document := metadata.Document{SchemaVersion: 2, Importable: true, Sheets: []metadata.Sheet{
		{Name: "main", SourceSheets: []string{"main"}, Columns: []metadata.Column{
			{Name: "cid", DataType: "text", Search: metadata.Presentation{Apply: true}},
			{Name: "name", DataType: "text"},
		}},
		{Name: "classification", SourceSheets: []string{"classification"}, Columns: []metadata.Column{
			{Name: "cid", DataType: "text", PrimaryKey: true, Search: metadata.Presentation{Apply: true}},
			{Name: "species", DataType: "text"},
		}},
	}}
	importer := &mockImporter{}
	_, err := appcreate.ImportTableWithMetadata(&mockStore{imp: importer}, file, document, 42, "shared searchable key", logging.Nop{})
	require.NoError(t, err)
	require.Equal(t, []string{"cid"}, importer.sasiColumns)
}
