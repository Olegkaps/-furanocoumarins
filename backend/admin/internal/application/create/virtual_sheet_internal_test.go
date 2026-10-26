package create

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestValidateUniqueColumnDefinitionsRejectsMalformedShape(t *testing.T) {
	err := validateUniqueColumnDefinitions("data", []string{"missing-type"})
	require.ErrorContains(t, err, "column definition")
}

func TestValidateUniqueColumnDefinitionsEnforcesIdentifiersAndUniqueness(t *testing.T) {
	require.NoError(t, validateUniqueColumnDefinitions("data", []string{"id TEXT", "name SET<TEXT>"}))
	require.Error(t, validateUniqueColumnDefinitions("data", []string{"bad-name TEXT"}))
	require.ErrorContains(t, validateUniqueColumnDefinitions("data", []string{"Name TEXT", "name TEXT"}), "duplicate")
}
