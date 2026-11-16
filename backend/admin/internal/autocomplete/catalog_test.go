package autocomplete

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSourceCatalogFuzzyFilterAndStableSeek(t *testing.T) {
	ctx := context.Background()
	index, err := New(ctx, []Entry{{Suggestion: Suggestion{Column: "name", Value: "Joined only"}}}, []string{"name"})
	require.NoError(t, err)
	defer index.Close()
	entries := []CatalogEntry{
		{ID: "2", Name: "angelica archangelica", Values: map[string]string{"v0": "Angelica archangelica"}},
		{ID: "1", Name: "angelica archangelica", Values: map[string]string{"v0": "Angelica archangelica"}},
		{ID: "3", Name: "angelica sylvestris", Values: map[string]string{"v0": "Angelica sylvestris"}},
		{ID: "4", Name: "anemone nemorosa", Values: map[string]string{"v0": "Anemone nemorosa"}},
	}
	require.NoError(t, index.BuildCatalog(ctx, "species", func(write func([]CatalogEntry) error) error { return write(entries) }))
	for _, text := range []string{"ANGELICA arch", "angelica archangelica", "anglica arch"} {
		hits, total, err := index.SearchCatalog(ctx, "species", text, "", "", 2)
		require.NoError(t, err)
		require.EqualValues(t, 2, total)
		require.Equal(t, []string{"1", "2"}, []string{hits[0].ID, hits[1].ID})
	}
	hits, total, err := index.SearchCatalog(ctx, "species", "an", "", "", 2)
	require.NoError(t, err)
	require.EqualValues(t, 4, total)
	require.Equal(t, []string{"4", "1"}, []string{hits[0].ID, hits[1].ID})
	next, _, err := index.SearchCatalog(ctx, "species", "an", hits[1].Name+"\x00"+hits[1].ID, "", 2)
	require.NoError(t, err)
	require.Equal(t, []string{"2", "3"}, []string{next[0].ID, next[1].ID})
	previous, _, err := index.SearchCatalog(ctx, "species", "an", "", next[0].Name+"\x00"+next[0].ID, 2)
	require.NoError(t, err)
	require.Equal(t, hits, previous)
	_, total, err = index.SearchCatalog(ctx, "species", "anglica arch", "", "", 0)
	require.NoError(t, err)
	require.EqualValues(t, 2, total)
	hits, _, err = index.SearchCatalog(ctx, "species", "az", "", "", 10)
	require.NoError(t, err)
	require.Empty(t, hits, "two-character tokens use prefix only")
	suggestions, err := index.Search(ctx, "angelica", nil, 10)
	require.NoError(t, err)
	require.Empty(t, suggestions, "source-only rows must not change observation autocomplete")
}

func TestCatalogValuesDoNotCombineAliasesAndReportEachMatchedField(t *testing.T) {
	ctx := context.Background()
	index, err := New(ctx, nil, nil)
	require.NoError(t, err)
	defer index.Close()
	entries := []CatalogEntry{
		{ID: "a", Name: "first", Values: map[string]string{"v0": "Alpha beta", "v1": "Gamma delta", "v2": "Alpha betaine"}},
		{ID: "b", Name: "second", Values: map[string]string{"v0": "Alpha delta"}},
	}
	require.NoError(t, index.BuildCatalog(ctx, "chemicals", func(write func([]CatalogEntry) error) error { return write(entries) }))
	hits, total, err := index.SearchCatalog(ctx, "chemicals", "alpha delta", "", "", 10)
	require.NoError(t, err)
	require.EqualValues(t, 1, total)
	require.Equal(t, "b", hits[0].ID)
	hits, total, err = index.SearchCatalog(ctx, "chemicals", "ALPHA bet", "", "", 10)
	require.NoError(t, err)
	require.EqualValues(t, 1, total)
	hits[0].Values = entries[0].Values
	hits, err = index.MatchCatalogPage(ctx, "chemicals", "ALPHA bet", hits)
	require.NoError(t, err)
	require.Equal(t, []string{"v0", "v2"}, hits[0].MatchedFields)
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	err = index.BuildCatalog(cancelled, "species", func(write func([]CatalogEntry) error) error { return write(entries) })
	require.ErrorIs(t, err, context.Canceled)
}

func TestCatalogTypoPrefixKeepsCountsAndMatchProvenance(t *testing.T) {
	ctx := context.Background()
	index, err := New(ctx, []Entry{{Suggestion: Suggestion{Column: "names", Value: "Archangelicin"}}}, []string{"names"})
	require.NoError(t, err)
	defer index.Close()
	entries := []CatalogEntry{
		{ID: "a", Name: "archangelicin", Values: map[string]string{"v0": "Archangelicin", "v1": "Gamma delta"}},
		{ID: "b", Name: "archangelicin acetate", Values: map[string]string{"v0": "Archangelicin acetate"}},
		{ID: "c", Name: "unrelated", Values: map[string]string{"v0": "Psoralen"}},
		{ID: "d", Name: "архангелицин", Values: map[string]string{"v0": "Архангелицин"}},
	}
	require.NoError(t, index.BuildCatalog(ctx, "chemicals", func(write func([]CatalogEntry) error) error { return write(entries) }))
	for _, text := range []string{"Arh", "Arch", "Xrch", "Arxh", "Arcz", "Arcxh", "Archanglicin"} {
		hits, total, err := index.SearchCatalog(ctx, "chemicals", text, "", "", 10)
		require.NoError(t, err, text)
		require.EqualValues(t, 2, total, text)
		_, count, err := index.SearchCatalog(ctx, "chemicals", text, "", "", 0)
		require.NoError(t, err, text)
		require.Equal(t, total, count, text)
		hits[0].Values = entries[0].Values
		hits[1].Values = entries[1].Values
		hits, err = index.MatchCatalogPage(ctx, "chemicals", text, hits)
		require.NoError(t, err, text)
		require.Equal(t, []string{"v0"}, hits[0].MatchedFields, text)
	}
	for _, text := range []string{"Арх", "АРГ", "Архх"} {
		hits, total, err := index.SearchCatalog(ctx, "chemicals", text, "", "", 10)
		require.NoError(t, err, text)
		require.EqualValues(t, 1, total, text)
		require.Equal(t, "d", hits[0].ID, text)
	}
	for _, text := range []string{"Xrzz", "Az", "Ах"} {
		hits, _, err := index.SearchCatalog(ctx, "chemicals", text, "", "", 10)
		require.NoError(t, err, text)
		require.Empty(t, hits, text)
	}
	hits, total, err := index.SearchCatalog(ctx, "chemicals", "Ar", "", "", 10)
	require.NoError(t, err)
	require.EqualValues(t, 2, total, "two-character exact prefix still works")
	hits, _, err = index.SearchCatalog(ctx, "chemicals", "Arh delta", "", "", 10)
	require.NoError(t, err)
	require.Empty(t, hits, "words from separate aliases must not combine")
	ordinary, err := index.Search(ctx, "Arh", nil, 10)
	require.NoError(t, err)
	require.Empty(t, ordinary, "ordinary autocomplete retains full-token fuzzy matching")
}
