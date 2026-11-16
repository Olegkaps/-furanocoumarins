package cassandra

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"

	domainsearch "admin/internal/domain/search"
	"admin/internal/pkg/metadata"
	"admin/internal/presentation/http/response"
)

var ErrCatalogUnavailable = errors.New("source catalog is unavailable for the active dataset; reimport the workbook to recover unjoined rows")

type CatalogColumn = domainsearch.ColumnMeta

type CatalogPage struct {
	Matches        map[string][]CatalogMatch `json:"matches,omitempty"`
	Kind           string                    `json:"kind"`
	PageSize       int                       `json:"page_size"`
	PrimaryColumn  string                    `json:"primary_column"`
	PreviousCursor string                    `json:"previous_cursor,omitempty"`
	NextCursor     string                    `json:"next_cursor,omitempty"`
	Columns        []CatalogColumn           `json:"columns"`
	Items          []map[string]any          `json:"items"`
}

// CatalogCount is deliberately separate from CatalogPage: cursor-page reads
// remain a primary-key seek and never pay for a table-wide aggregate.
type CatalogCount struct {
	Kind      string `json:"kind"`
	PageSize  int    `json:"page_size"`
	Total     int64  `json:"total"`
	PageCount int64  `json:"page_count"`
}

// CatalogRecord is one preserved source row used as a public entity-page
// fallback when that chemical or species is not present in the joined table.
type CatalogRecord struct {
	Kind          string          `json:"kind"`
	PrimaryColumn string          `json:"primary_column"`
	Columns       []CatalogColumn `json:"columns"`
	Item          map[string]any  `json:"item"`
}

type sourceCatalog struct {
	physical  string
	primary   string
	columns   []CatalogColumn
	nameOrder bool
}

func (s *Store) GetCatalogPage(ctx context.Context, kind, after, before string, pageSize int, query ...string) (*CatalogPage, error) {
	var err error
	after, err = decodeCatalogCursor(after)
	if err != nil {
		return nil, err
	}
	before, err = decodeCatalogCursor(before)
	if err != nil {
		return nil, err
	}
	if s == nil || s.db == nil {
		return nil, ErrCatalogUnavailable
	}
	if kind == "publications" {
		return s.pgPublicationCatalog(ctx, after, before, pageSize)
	}
	if kind != "chemicals" && kind != "species" {
		return nil, &response.UserError{E: fmt.Errorf("unknown catalog kind %q", kind)}
	}
	table, err := s.pgGetActiveTable(nil)
	if err != nil {
		return nil, err
	}
	if text := catalogFilter(query); text != "" {
		return s.filteredCatalogPage(ctx, table, kind, text, after, before, pageSize)
	}
	return s.pgSourceCatalog(ctx, table, kind, after, before, pageSize)
}

// GetCatalogCount returns catalog-wide navigation metadata. Callers should
// request it independently from cursor pages because COUNT(*) is not a seek.
func (s *Store) GetCatalogCount(ctx context.Context, kind string, pageSize int, query ...string) (*CatalogCount, error) {
	if s == nil || s.db == nil {
		return nil, ErrCatalogUnavailable
	}
	if kind == "publications" {
		return s.pgCatalogCount(ctx, kind, "chemdb.bibtex", pageSize)
	}
	if kind != "chemicals" && kind != "species" {
		return nil, &response.UserError{E: fmt.Errorf("unknown catalog kind %q", kind)}
	}
	table, err := s.pgGetActiveTable(nil)
	if err != nil {
		return nil, err
	}
	if text := catalogFilter(query); text != "" {
		return s.filteredCatalogCount(ctx, table, kind, text, pageSize)
	}
	catalog, err := s.sourceCatalog(ctx, table, kind)
	if err != nil {
		return nil, err
	}
	tableName, err := pgTable(catalog.physical)
	if err != nil {
		return nil, err
	}
	return s.pgCatalogCount(ctx, kind, tableName, pageSize)
}

func (s *Store) pgCatalogCount(ctx context.Context, kind, tableName string, pageSize int) (*CatalogCount, error) {
	var total int64
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+tableName).Scan(&total); err != nil {
		return nil, err
	}
	return &CatalogCount{Kind: kind, PageSize: pageSize, Total: total, PageCount: (total + int64(pageSize) - 1) / int64(pageSize)}, nil
}

func (s *Store) GetCatalogRecord(ctx context.Context, kind, column, value string) (*CatalogRecord, error) {
	if s == nil || s.db == nil {
		return nil, ErrCatalogUnavailable
	}
	if kind != "chemicals" && kind != "species" {
		return nil, &response.UserError{E: fmt.Errorf("catalog record kind must be chemicals or species")}
	}
	table, err := s.pgGetActiveTable(nil)
	if err != nil {
		return nil, err
	}
	return s.pgSourceCatalogRecord(ctx, table, kind, column, value)
}

// GetCatalogRecordByID resolves the immutable source-table primary key.  Public
// entity URLs use this rather than a mutable display name or SMILES value.
func (s *Store) GetCatalogRecordByID(ctx context.Context, kind, id string) (*CatalogRecord, error) {
	if s == nil || s.db == nil {
		return nil, ErrCatalogUnavailable
	}
	if kind != "chemicals" && kind != "species" {
		return nil, &response.UserError{E: fmt.Errorf("catalog record kind must be chemicals or species")}
	}
	table, err := s.pgGetActiveTable(nil)
	if err != nil {
		return nil, err
	}
	catalog, err := s.sourceCatalog(ctx, table, kind)
	if err != nil {
		return nil, err
	}
	return s.pgSourceCatalogRecord(ctx, table, kind, catalog.primary, id)
}

func (s *Store) pgSourceCatalog(ctx context.Context, table *Table, kind, after, before string, pageSize int) (*CatalogPage, error) {
	catalog, err := s.sourceCatalog(ctx, table, kind)
	if err != nil {
		return nil, err
	}
	orderColumn, err := pgColumn(catalog.primary)
	if err != nil {
		return nil, err
	}
	physicalTable, err := pgTable(catalog.physical)
	if err != nil {
		return nil, err
	}
	var rows *sql.Rows
	if catalog.nameOrder {
		expression, expressionErr := catalogNameExpression(kind, catalog.primary, catalog.columns)
		if expressionErr != nil {
			return nil, expressionErr
		}
		rows, err = catalogNameRows(ctx, s.db, physicalTable, orderColumn, expression, after, before, pageSize)
	} else {
		rows, err = catalogRows(ctx, s.db, physicalTable, orderColumn, after, before, pageSize)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]map[string]any, 0, pageSize)
	for rows.Next() {
		var raw string
		var name string
		if catalog.nameOrder {
			err = rows.Scan(&raw, &name)
		} else {
			err = rows.Scan(&raw)
		}
		if err != nil {
			return nil, err
		}
		item := map[string]any{}
		if err = json.Unmarshal([]byte(raw), &item); err != nil {
			return nil, fmt.Errorf("decode source row: %w", err)
		}
		if catalog.nameOrder {
			item[catalogSortField] = name
		}
		items = append(items, item)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	page := catalogPage(kind, pageSize, after, before, catalog.primary, items)
	page.PrimaryColumn = catalog.primary
	page.Columns = catalog.columns
	for _, item := range page.Items {
		delete(item, catalogSortField)
	}
	return page, nil
}

func (s *Store) pgSourceCatalogRecord(ctx context.Context, table *Table, kind, column, value string) (*CatalogRecord, error) {
	catalog, err := s.sourceCatalog(ctx, table, kind)
	if err != nil {
		return nil, err
	}
	if !containsCatalogColumn(catalog.columns, column) {
		return nil, &response.UserError{E: fmt.Errorf("column %q is not available in the %s source catalog", column, kind)}
	}
	physicalTable, err := pgTable(catalog.physical)
	if err != nil {
		return nil, err
	}
	quotedColumn, err := pgColumn(column)
	if err != nil {
		return nil, err
	}
	var raw string
	err = s.db.QueryRowContext(ctx, `SELECT row_to_json(source_row)::text FROM (SELECT * FROM `+physicalTable+` WHERE `+quotedColumn+`=$1 LIMIT 1) source_row`, value).Scan(&raw)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	item := map[string]any{}
	if err = json.Unmarshal([]byte(raw), &item); err != nil {
		return nil, fmt.Errorf("decode source row: %w", err)
	}
	return &CatalogRecord{Kind: kind, PrimaryColumn: catalog.primary, Columns: catalog.columns, Item: item}, nil
}

func (s *Store) sourceCatalog(ctx context.Context, table *Table, kind string) (*sourceCatalog, error) {
	return sourceCatalogQuery(ctx, s.db, table, kind)
}

type catalogQuerier interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func sourceCatalogQuery(ctx context.Context, db catalogQuerier, table *Table, kind string) (*sourceCatalog, error) {
	catalogName := SourceCatalogName(table.TableData)
	catalogTable, err := pgTable(catalogName)
	if err != nil {
		return nil, err
	}
	var exists bool
	if err = db.QueryRowContext(ctx, `SELECT to_regclass($1) IS NOT NULL`, catalogTable).Scan(&exists); err != nil {
		return nil, err
	}
	if !exists {
		return nil, ErrCatalogUnavailable
	}
	virtual := map[string]string{"chemicals": "structures", "species": "classification"}[kind]
	var physical, entityKind, primary, columnsJSON, nameOrder string
	err = db.QueryRowContext(ctx, `SELECT physical_table,entity_kind,primary_column,columns_json,COALESCE(to_jsonb(source_catalog)->>'name_order','') FROM `+catalogTable+` source_catalog WHERE virtual_name=$1`, virtual).
		Scan(&physical, &entityKind, &primary, &columnsJSON, &nameOrder)
	if err == sql.ErrNoRows {
		return nil, ErrCatalogUnavailable
	}
	if err != nil {
		return nil, err
	}
	if entityKind != kind {
		return nil, fmt.Errorf("source catalog kind mismatch for %q", virtual)
	}
	if err = ValidateSourceTable(table.TableData, table.TableSpecies, virtual, physical); err != nil {
		return nil, err
	}
	columns, err := parseCatalogColumns(columnsJSON)
	if err != nil {
		return nil, err
	}
	if table.MetadataVersion != nil {
		var raw []byte
		if err = db.QueryRowContext(ctx, `SELECT document FROM chemdb.metadata_versions WHERE version=$1`, *table.MetadataVersion).Scan(&raw); err != nil {
			return nil, err
		}
		var document metadata.Document
		if err = json.Unmarshal(raw, &document); err != nil {
			return nil, err
		}
		definitions := presentationColumns(document, virtual)
		for i := range columns {
			applyColumnPresentation(&columns[i], definitions)
		}
	}
	if !containsCatalogColumn(columns, primary) {
		return nil, fmt.Errorf("source catalog primary column %q is unavailable", primary)
	}
	return &sourceCatalog{physical: physical, primary: primary, columns: columns, nameOrder: nameOrder == "name_v1"}, nil
}

func containsCatalogColumn(columns []CatalogColumn, name string) bool {
	for _, column := range columns {
		if column.Column == name {
			return true
		}
	}
	return false
}

func (s *Store) pgPublicationCatalog(ctx context.Context, after, before string, pageSize int) (*CatalogPage, error) {
	rows, err := catalogRows(ctx, s.db, `chemdb.bibtex`, `article_id`, after, before, pageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]map[string]any, 0, pageSize)
	for rows.Next() {
		var raw string
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		item := map[string]any{}
		if err = json.Unmarshal([]byte(raw), &item); err != nil {
			return nil, fmt.Errorf("decode publication row: %w", err)
		}
		items = append(items, item)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	page := catalogPage("publications", pageSize, after, before, "article_id", items)
	page.PrimaryColumn = "article_id"
	page.Columns = []CatalogColumn{{Column: "article_id", Name: "Reference", DataType: "text", PrimaryKey: true}, {Column: "bibtex_text", Name: "Publication", DataType: "text"}}
	return page, nil
}

// catalogRows uses the source table's primary key (or bibtex article_id) as a
// B-tree-backed seek cursor. It intentionally avoids OFFSET and count scans.
func catalogRows(ctx context.Context, db *sql.DB, table, column, after, before string, pageSize int) (*sql.Rows, error) {
	if after != "" && before != "" {
		return nil, &response.UserError{E: fmt.Errorf("cursor and before cannot be used together")}
	}
	limit := pageSize + 1
	if before != "" {
		return db.QueryContext(ctx, `SELECT row_to_json(source_row)::text FROM (SELECT * FROM `+table+` WHERE `+column+` < $1 ORDER BY `+column+` DESC LIMIT $2) source_row ORDER BY `+column+` ASC`, before, limit)
	}
	if after != "" {
		return db.QueryContext(ctx, `SELECT row_to_json(source_row)::text FROM (SELECT * FROM `+table+` WHERE `+column+` > $1 ORDER BY `+column+` LIMIT $2) source_row`, after, limit)
	}
	return db.QueryContext(ctx, `SELECT row_to_json(source_row)::text FROM (SELECT * FROM `+table+` ORDER BY `+column+` LIMIT $1) source_row`, limit)
}

func catalogPage(kind string, pageSize int, after, before, primary string, items []map[string]any) *CatalogPage {
	page := &CatalogPage{Kind: kind, PageSize: pageSize, Items: items}
	hasMore := len(items) > pageSize
	if hasMore {
		if before != "" {
			items = items[1:]
		} else {
			items = items[:pageSize]
		}
		page.Items = items
	}
	if len(items) == 0 {
		return page
	}
	if after != "" || (before != "" && hasMore) {
		page.PreviousCursor = catalogCursor(items[0], primary)
	}
	if hasMore || before != "" {
		page.NextCursor = catalogCursor(page.Items[len(page.Items)-1], primary)
	}
	return page
}

func catalogCursor(item map[string]any, primary string) string {
	value, _ := item[primary].(string)
	if name, ok := item[catalogSortField].(string); ok {
		raw, _ := json.Marshal([]string{name, value})
		value = "\x00" + string(raw)
	}
	return base64.RawURLEncoding.EncodeToString([]byte(value))
}

func decodeCatalogCursor(cursor string) (string, error) {
	if cursor == "" {
		return "", nil
	}
	value, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil || len(value) == 0 {
		return "", &response.UserError{E: fmt.Errorf("invalid catalog cursor")}
	}
	return string(value), nil
}

func parseCatalogColumns(raw string) ([]CatalogColumn, error) {
	definitions, err := metadata.DecodeColumns([]byte(raw))
	if err != nil {
		return nil, fmt.Errorf("decode source columns: %w", err)
	}
	columns := make([]CatalogColumn, 0, len(definitions))
	for _, definition := range definitions {
		column := CatalogColumn{Column: definition.Name, Name: definition.Name, Description: definition.Description}
		if definition.Label != "" {
			column.Name = definition.Label
		}
		applyColumnDefinition(&column, definition)
		columns = append(columns, column)
	}
	return columns, nil
}
