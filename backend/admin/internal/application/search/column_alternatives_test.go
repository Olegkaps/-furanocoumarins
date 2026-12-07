package search

import (
	"testing"

	domainsearch "admin/internal/domain/search"
	"admin/internal/pkg/metadata"
	"admin/internal/pkg/searchquery"
	"github.com/stretchr/testify/require"
)

func TestLinkedColumnAlternativesPreserveCompoundExpression(t *testing.T) {
	columns := []domainsearch.ColumnMeta{{Column: "cid", DataType: "text"}, {Column: "planar", DataType: "text"}, {Column: "species", DataType: "text"}, {Column: "setcol", DataType: "set"}}
	groups := []metadata.ColumnGroup{{Name: "Identifiers", Columns: []string{"cid", "planar", "setcol", "missing"}}}
	alternatives := linkedColumnAlternatives("(cid = 'O''Brien' OR species = 'x') AND cid != '2'", groups, columns)
	require.Len(t, alternatives, 2)
	require.Equal(t, "((planar = 'O''Brien' OR species = 'x') AND planar != '2')", alternatives[0].Query)
	parsed, err := searchquery.Parse(alternatives[0].Query)
	require.NoError(t, err)
	require.Equal(t, "O'Brien", parsed.Left.Left.Value)
	require.Equal(t, "species", parsed.Left.Right.Column)
}
