package metadata

import (
	"github.com/stretchr/testify/require"
	"testing"
)

func TestChemicalNameList(t *testing.T) {
	require.True(t, (Column{Name: "names", DataType: "text", Domain: "chemical"}).IsChemicalNameList())
	for _, column := range []Column{
		{Name: "names", DataType: "text", Domain: "species"},
		{Name: "formula", DataType: "text", Domain: "chemical"},
		{Name: "names", DataType: "set", Domain: "chemical"},
		{Name: "names", DataType: "set", Domain: "chemical", SetChoices: []string{"a", "b"}},
	} {
		require.False(t, column.IsChemicalNameList())
	}
	require.Equal(t, []string{"Byakangelicin", "5-O-Methyl heraclenol, (+),2''R"}, ChemicalNames(" Byakangelicin =5-O-Methyl heraclenol, (+),2''R=Byakangelicin== "))
	require.Empty(t, ChemicalNames(" = = "))
}
