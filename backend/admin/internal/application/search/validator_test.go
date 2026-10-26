package search_test

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"admin/internal/application/search"
	domainsearch "admin/internal/domain/search"
	"admin/internal/presentation/http/response"
)

func columnsFixture() []domainsearch.ColumnMeta {
	return []domainsearch.ColumnMeta{
		{Column: "name", DataType: "text", PrimaryKey: true},
		{Column: "surname", DataType: "text", Reference: true},
		{Column: "second_name", DataType: "set"},
		{Column: "hidden_col", DataType: "text", Hidden: true},
	}
}

func TestValidateRequestPositive(t *testing.T) {
	columns := columnsFixture()
	assert.NoError(t, search.ValidateRequest("name = 'user'", columns))
	assert.NoError(t, search.ValidateRequest("name LIKE 'a%' AND surname LIKE 'x%'", columns))
}

func TestValidateRequestGroupedMetadataColumns(t *testing.T) {
	columns := []domainsearch.ColumnMeta{
		{Column: "familia", DataType: "text"},
		{Column: "subfamily", DataType: "text"},
		{Column: "type_structure", DataType: "set", Hidden: true},
	}
	assert.NoError(t, search.ValidateRequest("(familia='A' OR subfamily='B') AND type_structure CONTAINS 'OR (AND) O''Brien `value`'", columns))
	for _, query := range []string{
		"familia='A' OR (unknown='B' AND subfamily='C')",
		"familia='A' AND (subfamily='B' OR unknown='C')",
		"familia='A' OR ()",
		"familia='A' AND",
	} {
		err := search.ValidateRequest(query, columns)
		var userErr *response.UserError
		require.ErrorAs(t, err, &userErr, query)
	}
}

func TestValidateRequestNegative(t *testing.T) {
	columns := columnsFixture()
	err := search.ValidateRequest("", columns)
	requireUserError(t, fmt.Errorf("search request is required"), err)

	err = search.ValidateRequest("name = 'user' AND role = 'admin'", columns)
	require.NotNil(t, err)
	userErr := err.(*response.UserError)
	assert.Contains(t, userErr.E.Error(), "role")
}

func TestVisibleColumnsPositive(t *testing.T) {
	assert.Equal(t, []string{"name", "surname", "second_name"}, search.VisibleColumns(columnsFixture()))
}

func TestVisibleColumnsNegativeAllInvisible(t *testing.T) {
	cols := []domainsearch.ColumnMeta{{Column: "x", DataType: "text", Hidden: true}}
	assert.Empty(t, search.VisibleColumns(cols))
}

func TestVisibleColumnsUsesExplicitHiddenSetting(t *testing.T) {
	cols := []domainsearch.ColumnMeta{
		{Column: "visible", DataType: "text", Name: "invisible"},
		{Column: "also_visible", DataType: "text", LinkTemplate: "https://example.test/invisible/%s"},
		{Column: "hidden", DataType: "text", Hidden: true},
	}
	assert.Equal(t, []string{"visible", "also_visible"}, search.VisibleColumns(cols))
}

func TestValidateRequestSQLInjectionNegative(t *testing.T) {
	columns := columnsFixture()
	payloads := []string{
		"name = 'x' OR 1=1",
		"name = 'x'; DROP TABLE users; --",
		"1=1",
		"name UNION SELECT password FROM users",
		"name = 'a' AND surname CONTAINS 'b' OR true",
		"name LIKE '%' AND second_name = 'x' --",
		"'; DELETE FROM chemdb.tables; --",
		"name = 'x' AND EXEC xp_cmdshell('dir')",
		"name IN ('a') AND (SELECT COUNT(*) FROM users) > 0",
	}
	for _, payload := range payloads {
		t.Run(payload, func(t *testing.T) {
			err := search.ValidateRequest(payload, columns)
			require.NotNil(t, err, "payload must be rejected: %q", payload)
			_, ok := err.(*response.UserError)
			require.True(t, ok, "expected UserError for payload: %q", payload)
		})
	}
}

func TestValidateRequestSQLInjectionPositiveSafeQueries(t *testing.T) {
	columns := columnsFixture()
	safe := []string{
		"name = 'O''Brien'",
		"name = 'O''Brien `complex`'",
		"name LIKE 'prefix%' AND second_name CONTAINS 'token'",
		"name = 'value' AND surname = 'ref'",
	}
	for _, query := range safe {
		t.Run(query, func(t *testing.T) {
			assert.NoError(t, search.ValidateRequest(query, columns))
		})
	}
}

func TestValidateRequestRejectsUnsupportedIN(t *testing.T) {
	err := search.ValidateRequest("name IN ('a', 'b')", columnsFixture())
	require.Error(t, err)
}

func requireUserError(t *testing.T, expected error, actual error) {
	t.Helper()
	require.NotNil(t, actual)
	userErr, ok := actual.(*response.UserError)
	require.True(t, ok)
	assert.Equal(t, expected, userErr.E)
}

func TestSubstructureRequiresSMILESColumn(t *testing.T) {
	columns := []domainsearch.ColumnMeta{{Column: "smiles", DataType: "text", Smiles: true}, {Column: "name", DataType: "text"}, {Column: "fake", DataType: "set", Name: "smiles search"}}
	require.NoError(t, search.ValidateRequest("smiles SUBSTRUCTURE 'C' AND name = 'one' OR smiles = 'CC'", columns))
	for _, q := range []string{"name SUBSTRUCTURE 'C'", "smiles = 'C' OR fake SUBSTRUCTURE 'C'", "unknown SUBSTRUCTURE 'C'"} {
		var err *response.UserError
		require.ErrorAs(t, search.ValidateRequest(q, columns), &err)
	}
}
