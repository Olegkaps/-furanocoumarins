package cassandra

import (
	"admin/internal/autocomplete"
	"admin/internal/pkg/metadata"
	"github.com/stretchr/testify/require"
	"testing"
)

func TestClassificationAutocompletePairs(t *testing.T) {
	rank := func(name string, level int, tag string, searchable, hidden bool) autocomplete.Suggestion {
		return autocomplete.Suggestion{Column: name, DataType: "text", Classification: &metadata.Classification{Level: level, Tag: tag}, Search: metadata.Presentation{Apply: searchable}, Hidden: hidden}
	}
	base := []autocomplete.Suggestion{rank("species", 0, "", true, false), rank("genus", 1, "", true, false), rank("accepted_species", 0, "powo", false, false), rank("accepted_genus", 1, "powo", false, false)}
	require.Len(t, classificationAutocompletePairs(base), 1)
	for _, tc := range []struct {
		name    string
		columns []autocomplete.Suggestion
	}{
		{"missing", base[:1]},
		{"negative rank", []autocomplete.Suggestion{rank("bad", -1, "", true, false), base[1]}},
		{"search disabled", []autocomplete.Suggestion{base[0], rank("genus", 1, "", false, false)}},
		{"hidden searchable", []autocomplete.Suggestion{base[0], rank("genus", 1, "", true, true)}},
		{"different tags", []autocomplete.Suggestion{base[0], rank("genus", 1, "powo", true, false)}},
		{"ambiguous", append(append([]autocomplete.Suggestion{}, base...), rank("other", 0, "", true, false))},
		{"reserved name", append(append([]autocomplete.Suggestion{}, base...), autocomplete.Suggestion{Column: classificationAutocompleteColumn, DataType: "text", Search: metadata.Presentation{Apply: true}})},
	} {
		t.Run(tc.name, func(t *testing.T) { require.Empty(t, classificationAutocompletePairs(tc.columns)) })
	}
	require.Len(t, classificationAutocompletePairs([]autocomplete.Suggestion{rank("species", 0, "default", true, false), rank("genus", 1, "original", true, false)}), 1, "original-source aliases must stay in the same source")
	both := append(base, rank("powo_species", 0, "powo", true, false), rank("powo_genus", 1, "powo", true, false))
	require.Len(t, classificationAutocompletePairs(both), 2)
}
