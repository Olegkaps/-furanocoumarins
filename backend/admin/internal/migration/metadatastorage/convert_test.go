package metadatastorage

import (
	"encoding/json"
	"fmt"
	"testing"

	"admin/internal/pkg/metadata"
	"github.com/stretchr/testify/require"
)

func TestDocumentMigrationArchivesUnsupportedRankWithoutChangingRawEvidence(t *testing.T) {
	for _, rank := range []int{-1, 10000} {
		for _, importable := range []bool{false, true} {
			raw := []byte(fmt.Sprintf(`{"schema_version":1,"importable":%t,"legacy_metadata":[["classification","species","clas[%d] search","","Species"]],"sheets":[{"name":"classification","source_sheets":["Taxa"],"columns":[{"name":"species","data_type":"text","search":true,"classification":{"level":%d}}]}]}`, importable, rank, rank))
			document, err := Document(raw)
			if importable {
				require.ErrorContains(t, err, "unsupported historical classification rank")
				continue
			}
			require.NoError(t, err)
			require.Nil(t, document.Sheets[0].Columns[0].Classification)
			require.True(t, document.Sheets[0].Columns[0].Search.Apply)
			require.Equal(t, fmt.Sprintf("clas[%d] search", rank), document.LegacyMetadata[0][2])
		}
	}
}

func TestDocumentConvertsHistoricalPresentationWithoutChangingSchemaOrArchive(t *testing.T) {
	raw := []byte(`{"schema_version":1,"importable":false,"legacy_metadata":[["main","x","text","","X"]],"sheets":[{"name":"main","source_sheets":["Observations"],"columns":[{"name":"x","data_type":"text","search":true,"show_in_results":true,"result_order":7},{"name":"y","data_type":"text","show_in_results":true,"result_order":0},{"name":"z","data_type":"text","show_in_results":true,"result_order":0}]}]}`)
	document, err := Document(raw)
	require.NoError(t, err)
	require.Equal(t, 1, document.SchemaVersion)
	require.False(t, document.Importable)
	require.Equal(t, [][]string{{"main", "x", "text", "", "X"}}, document.LegacyMetadata)
	columns := document.Sheets[0].Columns
	require.Equal(t, metadata.Presentation{Apply: true, Order: 1}, columns[0].Search)
	require.Equal(t, metadata.Presentation{Apply: true, Order: 8}, columns[0].ShowInResults)
	require.Equal(t, columns[1].ShowInResults, columns[2].ShowInResults)
	require.Equal(t, 1, columns[1].ShowInResults.Order)
	encoded, err := json.Marshal(document)
	require.NoError(t, err)
	var current metadata.Document
	require.NoError(t, json.Unmarshal(encoded, &current))
	require.Equal(t, document, current)
	require.NotContains(t, string(encoded), "result_order")
	_, err = Document([]byte(`{"sheets":[{"columns":[null]}]}`))
	require.Error(t, err)
}

func TestColumnMigrationPreservesHistoricalScientificSemantics(t *testing.T) {
	column, err := Column("id", "external[structures] keycolumn chemical search table_2 list_name chemical_page default[original] link[/chemical/%s]", "Description", "Chemical")
	require.NoError(t, err)
	require.True(t, column.PrimaryKey)
	require.Equal(t, "chemical", column.Domain)
	require.True(t, column.Search.Apply)
	require.True(t, column.ListName)
	require.True(t, column.ShowOnChemicalPage.Apply)
	require.Equal(t, 3, column.ShowInResults.Order)
	require.Equal(t, "original", column.DefaultColumn)
	require.Equal(t, "/chemical/%s", column.LinkTemplate)
	columns, err := Columns([]byte(`[["classification","species","primary invisible clas[0][powo] species_page","","Species"],["structures","smiles","set[<>] SMILES","","Structure"],["main","ref","ref[]","","Publication"]]`))
	require.NoError(t, err)
	require.Equal(t, &metadata.Classification{Level: 0, Tag: "powo"}, columns[0].Classification)
	require.True(t, columns[0].Hidden)
	require.True(t, columns[0].PrimaryKey)
	require.True(t, columns[0].ShowOnSpeciesPage.Apply)
	require.Equal(t, "set", columns[1].DataType)
	require.True(t, columns[1].Smiles)
	require.True(t, columns[2].Reference)
	for _, rank := range []string{"family", "-1", "10000"} {
		partial, err := LegacyColumn([]string{"classification", "bad_rank", "clas[" + rank + "] search", "", "Rank"})
		require.Error(t, err)
		require.Nil(t, partial.Classification)
		require.True(t, partial.Search.Apply, "an unrepresentable archived rank must not discard later flags")
	}
	for _, raw := range []string{`[1]`, `[["classification","valid","text"],1]`, `[{"name":"invalid","search":{"apply":"wrong","order":1}}]`} {
		columns, err := Columns([]byte(raw))
		require.Error(t, err)
		require.Nil(t, columns, "structural errors must not be treated as partial archived definitions")
	}
}
