package cassandra

import (
	"testing"

	"admin/internal/pkg/searchquery"
	"github.com/stretchr/testify/require"
)

func TestChemicalHintExpressionPreservesChemicalBooleanConditions(t *testing.T) {
	columns := []CatalogColumn{{Column: "id", DataType: "text"}, {Column: "cas_no", DataType: "text"}, {Column: "names", DataType: "text", Domain: "chemical"}, {Column: "tags", DataType: "set"}, {Column: "type_structure", DataType: "set"}}
	for _, test := range []struct {
		query, where string
		args         []any
		eligible     bool
	}{
		{"id='c2' AND species='absent'", `"id" = $1`, []any{"c2"}, true},
		{"species='absent' OR cas_no='2430018-74-7'", `"cas_no" = $1`, []any{"2430018-74-7"}, true},
		{"(id='c1' OR species='x') AND (cas_no='a' OR id='c2')", `"id" = $1 AND ("cas_no" = $2 OR "id" = $3)`, []any{"c1", "a", "c2"}, true},
		{"species='x'", "", nil, true},
		{"id!='c2' OR id='c1'", `"id" = $1`, []any{"c1"}, true},
		{"cas_no='2430018-74-7' OR type_structure CONTAINS 'aaa'", `"cas_no" = $1`, []any{"2430018-74-7"}, true},
		{"cas_no='2430018-74-7' AND type_structure CONTAINS 'aaa'", "", nil, false},
		{"(cas_no='a' AND type_structure CONTAINS 'aaa') OR id='c1'", `"id" = $1`, []any{"c1"}, true},
		{"cas_no='a' AND (type_structure CONTAINS 'aaa' OR id='c1')", `"cas_no" = $1 AND "id" = $2`, []any{"a", "c1"}, true},
		{"cas_no='a' AND (type_structure CONTAINS 'aaa' OR species='x')", "", nil, false},
		{"names LIKE 'name%'", "", nil, false},
		{"tags CONTAINS 'x'", "", nil, false},
		{"names CONTAINS 'O''Brien'", `EXISTS (SELECT 1 FROM unnest(string_to_array("names", '=')) AS chemical_alias(value) WHERE btrim(chemical_alias.value) <> '' AND btrim(chemical_alias.value) = $1)`, []any{"O'Brien"}, true},
	} {
		t.Run(test.query, func(t *testing.T) {
			expression, err := searchquery.Parse(test.query)
			require.NoError(t, err)
			projected, eligible := chemicalHintExpression(expression, columns)
			require.Equal(t, test.eligible, eligible)
			if test.where == "" {
				require.Nil(t, projected)
				return
			}
			where, args, err := pgExpressionWhere(projected, nil, map[string]bool{"names": true})
			require.NoError(t, err)
			require.Equal(t, test.where, where)
			require.Equal(t, test.args, args)
		})
	}
}

func TestChemicalAlternativeFamilyUsesObservationPresenceAndExcludesAllMatches(t *testing.T) {
	family := &StereoisomerFamily{GroupValue: "planar", Items: []Stereoisomer{
		{ID: "matched", Item: map[string]any{"id": "matched"}, HasObservations: true},
		{ID: "also_matched", Item: map[string]any{"id": "also_matched"}, HasObservations: true},
		{ID: "other", Item: map[string]any{"id": "other"}, HasObservations: true},
		{ID: "unjoined", Item: map[string]any{"id": "unjoined"}},
	}}
	result := chemicalAlternativeFamily(family, map[string]bool{"matched": true, "also_matched": true})
	require.Nil(t, result.Representative, "missing representative must not borrow a member's details")
	require.Equal(t, []string{"matched", "also_matched"}, result.MatchedIDs)
	require.Equal(t, []map[string]any{{"id": "other"}}, result.Items, "zero species/reference counts still have observations")
	family.Items = append(family.Items, Stereoisomer{ID: "planar", Item: map[string]any{"id": "planar"}})
	require.Equal(t, map[string]any{"id": "planar"}, chemicalAlternativeFamily(family, nil).Representative)
}
