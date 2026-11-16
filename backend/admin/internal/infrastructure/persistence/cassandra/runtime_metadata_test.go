package cassandra

import (
	"context"
	"encoding/json"
	"testing"

	"admin/internal/pkg/metadata"
	"github.com/DATA-DOG/go-sqlmock"
	"github.com/stretchr/testify/require"
)

func TestStructureColumnsReadCurrentDefinitionsWithoutSearchFlag(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	rows := sqlmock.NewRows([]string{"column", "show_name", "type"})
	for _, dataType := range []string{"text", "set"} {
		name := "structured_" + dataType
		definition := metadata.Column{Name: name, DataType: dataType, Smiles: true}
		definition.NormalizePresentation(1)
		raw, err := json.Marshal(definition)
		require.NoError(t, err)
		rows.AddRow(name, "", string(raw))
	}
	rows.AddRow("ordinary", "SMILES label", `{"name":"ordinary","data_type":"text","link_template":"/SMILES/%s"}`)
	mock.ExpectQuery(`SELECT "column",show_name,type FROM "chemdb"\."meta_fixture" ORDER BY "column"`).WillReturnRows(rows).RowsWillBeClosed()
	columns, err := structureColumns(context.Background(), db, "chemdb.meta_fixture")
	require.NoError(t, err)
	require.Len(t, columns, 2)
	for index, dataType := range []string{"text", "set"} {
		current := columns[index]
		require.Equal(t, "structured_"+dataType, current.Column)
		require.Equal(t, current.Column, current.ShowName)
		require.Equal(t, dataType, current.DataType)
		require.True(t, current.Smiles)
		require.False(t, current.Search.Apply)
		require.Equal(t, "chemicals", current.Group)
	}
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestRuntimeMetadataUsesResolvedSourceDefinitionsRegardlessOfSheetOrder(t *testing.T) {
	document := metadata.Document{SchemaVersion: 2, Importable: true, Sheets: []metadata.Sheet{
		{Name: "classification", SourceSheets: []string{"Taxa"}, Columns: []metadata.Column{
			{Name: "cid", Label: "Species ID", DataType: "text", PrimaryKey: true},
			{Name: "accepted", DataType: "text", Hidden: true},
			{Name: "species", DataType: "text", Classification: &metadata.Classification{Level: 0}, DefaultColumn: "accepted", LinkTemplate: "/species/%s"},
		}, CountColumn: "accepted"},
		{Name: "structures", SourceSheets: []string{"Chemicals"}, Columns: []metadata.Column{
			{Name: "chem", DataType: "text", PrimaryKey: true},
			{Name: "smiles", DataType: "text", Smiles: true},
		}},
		{Name: "main", SourceSheets: []string{"Observations"}, Columns: []metadata.Column{
			{Name: "cid", DataType: "text"}, {Name: "chem", DataType: "text"},
		}},
	}}
	definitions := presentationColumns(document, "")
	require.True(t, definitions["cid"].PrimaryKey)
	require.Equal(t, "species", definitions["cid"].Domain)
	require.True(t, definitions["chem"].PrimaryKey)
	require.Equal(t, "chemical", definitions["chem"].Domain)
	columns, err := toDomainColumnMeta([]*ColumnMeta{{Column: "cid", Type: "text"}, {Column: "chem", Type: "text"}, {Column: "species", Type: "text"}, {Column: "accepted", Type: "text"}, {Column: "smiles", Type: "text"}}, document)
	require.NoError(t, err)
	encoded, err := json.Marshal(columns)
	require.NoError(t, err)
	var wire []map[string]any
	require.NoError(t, json.Unmarshal(encoded, &wire))
	byName := map[string]map[string]any{}
	for _, column := range wire {
		require.NotContains(t, column, "type")
		require.Equal(t, "text", column["data_type"])
		byName[column["column"].(string)] = column
	}
	require.Equal(t, true, byName["cid"]["primary_key"])
	require.Equal(t, "species", byName["cid"]["domain"])
	require.Equal(t, "accepted", byName["species"]["default_column"])
	require.Equal(t, "/species/%s", byName["species"]["link_template"])
	require.Equal(t, map[string]any{"level": float64(0)}, byName["species"]["classification"])
	require.Equal(t, "species", byName["accepted"]["entity_count_key"])
	require.Equal(t, true, byName["smiles"]["smiles"])
}

func TestRuntimeMetadataRejectsHistoricalDeclarations(t *testing.T) {
	_, err := toDomainColumnMeta([]*ColumnMeta{
		{Column: "chemical_id", Type: "external[structures] keycolumn chemical"},
		{Column: "species_id", Type: "external[classification] keycolumn specie"},
		{Column: "internal", Type: "text keycolumn"},
	}, metadata.Document{})
	require.Error(t, err)
}

func TestSourceCatalogReadsStructuredDefinitionsOnly(t *testing.T) {
	for _, raw := range []string{
		`[{"name":"species","label":"Species","data_type":"text","primary_key":true,"classification":{"level":0,"tag":"powo"},"default_column":"original","search":{"apply":true,"order":2},"show_in_results":{"apply":true,"order":3},"show_on_chemical_page":{"apply":false,"order":1},"show_on_species_page":{"apply":true,"order":1}}]`,
	} {
		columns, err := parseCatalogColumns(raw)
		require.NoError(t, err)
		require.Len(t, columns, 1)
		column := columns[0]
		require.Equal(t, "species", column.Column)
		require.Equal(t, "Species", column.Name)
		require.Equal(t, "text", column.DataType)
		require.True(t, column.PrimaryKey)
		require.Equal(t, &metadata.Classification{Level: 0, Tag: "powo"}, column.Classification)
		require.Equal(t, "original", column.DefaultColumn)
		require.True(t, column.Search.Apply)
		require.True(t, column.ShowOnSpeciesPage.Apply)
	}
	_, err := parseCatalogColumns(`[["classification","species","primary search clas[0]","","Species"]]`)
	require.Error(t, err)
}

func TestRuntimeMetadataPreservesHiddenFactComment(t *testing.T) {
	comment := metadata.Column{Name: "observation_note", DataType: "text", FactComment: true, Hidden: true}
	comment.NormalizePresentation(1)
	raw, err := json.Marshal(comment)
	require.NoError(t, err)

	columns, err := toDomainColumnMeta([]*ColumnMeta{{Column: comment.Name, Type: string(raw)}}, metadata.Document{})
	require.NoError(t, err)
	require.Len(t, columns, 1)
	require.True(t, columns[0].FactComment)
	require.True(t, columns[0].Hidden)

	// Applying a pinned definition updates the marker without changing data.
	comment.FactComment = false
	document := metadata.Document{SchemaVersion: 2, Sheets: []metadata.Sheet{
		{Name: "main", Columns: []metadata.Column{comment}},
	}}
	columns, err = toDomainColumnMeta([]*ColumnMeta{{Column: comment.Name, Type: string(raw)}}, document)
	require.NoError(t, err)
	require.False(t, columns[0].FactComment)
}
