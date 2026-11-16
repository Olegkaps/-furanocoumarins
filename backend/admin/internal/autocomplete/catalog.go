package autocomplete

import (
	"context"
	"regexp"
	"sort"
	"strings"

	"github.com/blevesearch/bleve/v2"
	"github.com/blevesearch/bleve/v2/search/query"
)

// Each value has its own opaque field: words must match one source name, not
// fragments spread across different aliases or classification sources.
type CatalogEntry struct {
	ID, Name      string
	Values        map[string]string
	MatchedFields []string
}

type catalogIndex struct {
	index  bleve.Index
	fields []string
}

// BuildCatalog streams source batches into the disposable value generation.
func (i *Index) BuildCatalog(ctx context.Context, kind string, read func(func([]CatalogEntry) error) error) error {
	mapping := bleve.NewIndexMapping()
	if err := mapping.AddCustomAnalyzer("values", map[string]interface{}{"type": "custom", "tokenizer": "unicode", "token_filters": []string{"to_lower"}}); err != nil {
		return err
	}
	mapping.DefaultAnalyzer = "values"
	mapping.StoreDynamic, mapping.DocValuesDynamic = false, false
	mapping.DefaultMapping.Dynamic = true
	index, err := bleve.NewMemOnly(mapping)
	if err != nil {
		return err
	}
	fields := map[string]bool{}
	err = read(func(entries []CatalogEntry) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		batch := index.NewBatch()
		for _, entry := range entries {
			for field := range entry.Values {
				fields[field] = true
			}
			if err := batch.Index(entry.Name+"\x00"+entry.ID, entry.Values); err != nil {
				return err
			}
		}
		return index.Batch(batch)
	})
	if err != nil {
		_ = index.Close()
		return err
	}
	catalog := &catalogIndex{index: index}
	for field := range fields {
		catalog.fields = append(catalog.fields, field)
	}
	sort.Strings(catalog.fields)
	if i.catalogs == nil {
		i.catalogs = map[string]*catalogIndex{}
	}
	i.catalogs[kind] = catalog
	return nil
}

// Bleve's FuzzyQuery edits complete terms. Catalog filters also accept one
// insertion, deletion or substitution within a prefix of a longer name.
func catalogQueryParts(text, field string) []query.Query {
	parts := textQueryParts(text, field)
	for n, word := range textQueryWords(text) {
		runes := []rune(word)
		if len(runes) < 3 {
			continue
		}

		alternatives := make([]string, 0, len(runes)*3+1)
		for position := range runes {
			left, right := regexp.QuoteMeta(string(runes[:position])), regexp.QuoteMeta(string(runes[position+1:]))
			alternatives = append(alternatives, left+right, left+"."+right)
		}

		for position := 0; position <= len(runes); position++ {
			alternatives = append(alternatives, regexp.QuoteMeta(string(runes[:position]))+"."+regexp.QuoteMeta(string(runes[position:])))
		}

		fuzzyPrefix := bleve.NewRegexpQuery("(" + strings.Join(alternatives, "|") + ").*")
		fuzzyPrefix.SetField(field)
		parts[n] = bleve.NewDisjunctionQuery(parts[n], fuzzyPrefix)
	}
	return parts
}

func (c *catalogIndex) queries(text string) []query.Query {
	parts := make([]query.Query, 0, len(c.fields))
	for _, field := range c.fields {
		words := catalogQueryParts(text, field)
		if len(words) > 0 {
			parts = append(parts, bleve.NewConjunctionQuery(words...))
		}
	}
	return parts
}

// SearchCatalog seeks identities; count uses the identical query with size zero.
// Match provenance is queried only for the bounded page's document identities.
func (i *Index) SearchCatalog(ctx context.Context, kind, text, after, before string, limit int) ([]CatalogEntry, uint64, error) {
	catalog := i.catalogs[kind]
	if catalog == nil {
		return nil, 0, nil
	}
	parts := catalog.queries(text)
	if len(parts) == 0 {
		return []CatalogEntry{}, 0, nil
	}
	request := bleve.NewSearchRequestOptions(bleve.NewDisjunctionQuery(parts...), limit, 0, false)
	request.SortBy([]string{"_id"})
	if after != "" {
		request.SearchAfter = []string{after}
	}
	if before != "" {
		request.SearchBefore = []string{before}
	}
	result, err := catalog.index.SearchInContext(ctx, request)
	if err != nil {
		return nil, 0, err
	}
	entries := make([]CatalogEntry, 0, len(result.Hits))
	for _, hit := range result.Hits {
		name, id, _ := strings.Cut(hit.ID, "\x00")
		entries = append(entries, CatalogEntry{ID: id, Name: name})
	}
	return entries, result.Total, nil
}

// MatchCatalogPage identifies provenance only among fields present in these hits.
func (i *Index) MatchCatalogPage(ctx context.Context, kind, text string, entries []CatalogEntry) ([]CatalogEntry, error) {
	catalog := i.catalogs[kind]
	ids, positions := []string{}, map[string]int{}
	fields := map[string]bool{}
	for n, entry := range entries {
		id := entry.Name + "\x00" + entry.ID
		ids = append(ids, id)
		positions[id] = n
		for field := range entry.Values {
			fields[field] = true
		}
	}
	if len(ids) == 0 {
		return entries, nil
	}
	ordered := []string{}
	for field := range fields {
		ordered = append(ordered, field)
	}
	sort.Strings(ordered)
	for _, field := range ordered {
		part := bleve.NewConjunctionQuery(catalogQueryParts(text, field)...)
		matchQuery := bleve.NewConjunctionQuery(part, bleve.NewDocIDQuery(ids))
		matches, err := catalog.index.SearchInContext(ctx, bleve.NewSearchRequestOptions(matchQuery, len(ids), 0, false))
		if err != nil {
			return nil, err
		}
		for _, hit := range matches.Hits {
			entry := &entries[positions[hit.ID]]
			entry.MatchedFields = append(entry.MatchedFields, field)
		}
	}
	return entries, nil
}
