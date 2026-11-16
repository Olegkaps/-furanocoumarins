package cassandra

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"admin/internal/autocomplete"
	"admin/internal/presentation/http/response"
	"github.com/lib/pq"
)

func catalogFilter(values []string) string {
	if len(values) == 0 {
		return ""
	}
	return strings.TrimSpace(values[0])
}

func (s *Store) catalogFilterBoundary(ctx context.Context, catalog *sourceCatalog, kind, cursor string) (string, error) {
	if cursor == "" {
		return "", nil
	}
	if strings.HasPrefix(cursor, "\x00") {
		var values []string
		if err := json.Unmarshal([]byte(cursor[1:]), &values); err != nil || len(values) != 2 {
			return "", &response.UserError{E: fmt.Errorf("invalid catalog cursor")}
		}
		return values[0] + "\x00" + values[1], nil
	}
	table, err := pgTable(catalog.physical)
	if err != nil {
		return "", err
	}
	primary, err := pgColumn(catalog.primary)
	if err != nil {
		return "", err
	}
	name, err := catalogNameExpression(kind, catalog.primary, catalog.columns)
	if err != nil {
		return "", err
	}
	var value string
	err = s.db.QueryRowContext(ctx, `SELECT `+name+` FROM `+table+` WHERE `+primary+`=$1`, cursor).Scan(&value)
	return value + "\x00" + cursor, err
}

func (s *Store) filteredCatalogPage(ctx context.Context, table *Table, kind, text, after, before string, size int) (*CatalogPage, error) {
	catalog, err := s.sourceCatalog(ctx, table, kind)
	if err != nil {
		return nil, err
	}
	afterKey, err := s.catalogFilterBoundary(ctx, catalog, kind, after)
	if err != nil {
		return nil, err
	}
	beforeKey, err := s.catalogFilterBoundary(ctx, catalog, kind, before)
	if err != nil {
		return nil, err
	}
	var page *CatalogPage
	_, err = s.withAutocompleteDataset(ctx, nil, table.TableData, func(ctx context.Context, index *autocomplete.Index) ([]autocomplete.Suggestion, error) {
		entries, _, err := index.SearchCatalog(ctx, kind, text, afterKey, beforeKey, size+1)
		if err != nil {
			return nil, err
		}
		items, err := s.catalogHitRows(ctx, catalog, entries)
		if err != nil {
			return nil, err
		}
		variants := map[string]map[string]CatalogMatch{}
		for _, item := range items {
			id, _ := item[catalog.primary].(string)
			variants[id] = catalogVariants(kind, catalog.primary, catalog.columns, item)
		}
		for n := range entries {
			entries[n].Values = catalogVariantValues(variants[entries[n].ID])
		}
		entries, err = index.MatchCatalogPage(ctx, kind, text, entries)
		if err != nil {
			return nil, err
		}
		page = catalogPage(kind, size, after, before, catalog.primary, items)
		page.Matches = map[string][]CatalogMatch{}
		visible := map[string]bool{}
		for _, item := range page.Items {
			id, _ := item[catalog.primary].(string)
			visible[id] = true
		}
		for _, entry := range entries {
			if !visible[entry.ID] {
				continue
			}
			seen := map[string]bool{}
			for _, field := range entry.MatchedFields {
				match := variants[entry.ID][field]
				key := match.Column + "\x00" + match.Tag + "\x00" + match.Value
				if !seen[key] {
					page.Matches[entry.ID] = append(page.Matches[entry.ID], match)
					seen[key] = true
				}
			}
		}

		page.PrimaryColumn, page.Columns = catalog.primary, catalog.columns
		for _, item := range page.Items {
			delete(item, catalogSortField)
		}
		return nil, nil
	}, table.MetadataVersion)
	if err != nil {
		return nil, err
	}
	return page, nil
}

func (s *Store) catalogHitRows(ctx context.Context, catalog *sourceCatalog, entries []autocomplete.CatalogEntry) ([]map[string]any, error) {
	items := make([]map[string]any, 0, len(entries))
	if len(entries) == 0 {
		return items, nil
	}
	table, err := pgTable(catalog.physical)
	if err != nil {
		return nil, err
	}
	primary, err := pgColumn(catalog.primary)
	if err != nil {
		return nil, err
	}
	ids := make([]string, len(entries))
	for n, entry := range entries {
		ids[n] = entry.ID
	}
	rows, err := s.db.QueryContext(ctx, `SELECT row_to_json(source_row)::text FROM (SELECT * FROM `+table+` WHERE `+primary+`=ANY($1)) source_row`, pq.Array(ids))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byID := map[string]map[string]any{}
	for rows.Next() {
		var raw string
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		item := map[string]any{}
		if err = json.Unmarshal([]byte(raw), &item); err != nil {
			return nil, err
		}
		id, _ := item[catalog.primary].(string)
		byID[id] = item
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if item := byID[entry.ID]; item != nil {
			item[catalogSortField] = entry.Name
			items = append(items, item)
		}
	}
	return items, nil
}

func (s *Store) filteredCatalogCount(ctx context.Context, table *Table, kind, text string, size int) (*CatalogCount, error) {
	if _, err := s.sourceCatalog(ctx, table, kind); err != nil {
		return nil, err
	}
	var total uint64
	_, err := s.withAutocompleteDataset(ctx, nil, table.TableData, func(ctx context.Context, index *autocomplete.Index) ([]autocomplete.Suggestion, error) {
		var err error
		_, total, err = index.SearchCatalog(ctx, kind, text, "", "", 0)
		return nil, err
	}, table.MetadataVersion)
	if err != nil {
		return nil, err
	}
	return &CatalogCount{Kind: kind, PageSize: size, Total: int64(total), PageCount: (int64(total) + int64(size) - 1) / int64(size)}, nil
}
