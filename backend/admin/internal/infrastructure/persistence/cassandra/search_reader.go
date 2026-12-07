package cassandra

import (
	"admin/internal/chemistry"
	"admin/internal/pkg/metadata"
	"admin/internal/pkg/searchquery"
	"context"
	"encoding/json"
	"fmt"
	"github.com/gofiber/fiber/v2"
	"sort"
	"strings"
	"time"

	domainsearch "admin/internal/domain/search"
)

// SearchReader loads metadata and search rows from Cassandra.
type SearchReader struct {
	store *Store
}

func NewSearchReader(store *Store) *SearchReader {
	return &SearchReader{store: store}
}

func (r *SearchReader) ActiveTableVersion(c *fiber.Ctx) (domainsearch.TableVersion, error) {
	table, err := r.store.GetActiveTable(c)
	if err != nil {
		return domainsearch.TableVersion{}, err
	}
	return tableVersion(table), nil
}

func (r *SearchReader) FetchMetadata(c *fiber.Ctx) (*domainsearch.MetadataResponse, error) {
	activeTable, err := r.store.GetActiveTable(c)
	if err != nil {
		return nil, err
	}

	columns, err := r.store.GetColumnMeta(c, activeTable)
	if err != nil {
		return nil, err
	}

	ctx := context.Background()
	if c != nil {
		ctx = c.UserContext()
	}
	document, err := r.store.DatasetMetadata(ctx, activeTable)
	if err != nil {
		return nil, err
	}
	var generated *[]metadata.ResolvedGeneratedSearchColumn
	if document.GeneratedSearchColumns != nil {
		physical := []metadata.Column{}
		definitions := presentationColumns(document, "")
		for _, column := range columns {
			definition, found := definitions[column.Column]
			if !found {
				var err error
				definition, err = metadata.DecodeColumn(column.Type)
				if err != nil {
					return nil, err
				}
			}
			physical = append(physical, definition)
		}
		resolved, resolveErr := document.ResolveGeneratedSearchColumns(physical)
		if resolveErr != nil {
			return nil, resolveErr
		}
		generated = &resolved
	}
	runtimeColumns, err := toDomainColumnMeta(columns, document)
	if err != nil {
		return nil, err
	}
	version := tableVersion(activeTable)
	var columnGroups []metadata.ColumnGroup
	for _, sheet := range document.Sheets {
		columnGroups = append(columnGroups, sheet.ColumnGroups...)
	}
	return &domainsearch.MetadataResponse{
		Metadata:               runtimeColumns,
		ColumnGroups:           columnGroups,
		GeneratedSearchColumns: generated,
		TableTimestamp:         activeTable.Timestamp,
		MetadataVersion:        version.MetadataVersion,
		TableVersion:           version,
	}, nil
}

func (r *SearchReader) FetchSearchData(
	c *fiber.Ctx,
	version domainsearch.TableVersion,
	query, selectClause string,
) ([]map[string]any, error) {
	active, err := r.ActiveTableVersion(c)
	if err != nil {
		return nil, err
	}
	if !active.Equal(version) {
		return nil, fmt.Errorf("active dataset changed; retry search")
	}
	if r.store.db == nil {
		return r.store.GetColumnWhere(version.TableData, selectClause, query)
	}
	ctx := context.Background()
	if c != nil {
		ctx = c.UserContext()
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	resolve := func(e *searchquery.Expression) (structureMatches, error) {
		flags := e.StructureFlags
		matches, err := r.store.searchStructures(ctx, e.Value, []string{e.Column}, 100000, chemistry.Options{BondOrder: flags[0], AllowHeteroAtoms: flags[1], Stereochemistry: flags[2]}, false, version.TableData)
		set := false
		if len(matches) > 0 {
			set = matches[0].DataType == "set"
		}

		values := make([]string, len(matches))
		for n, m := range matches {
			values[n] = m.Value
		}
		return structureMatches{values: values, set: set}, err
	}
	nameLists := map[string]bool{}
	if strings.Contains(query, "CONTAINS") {
		// Read definitions belonging to the pinned dataset, not a newly active one.
		var meta string
		if err := r.store.db.QueryRowContext(ctx, `SELECT table_meta FROM chemdb.tables WHERE table_data=$1`, version.TableData).Scan(&meta); err != nil {
			return nil, err
		}
		quoted, err := pgTable(meta)
		if err != nil {
			return nil, err
		}
		rows, err := r.store.db.QueryContext(ctx, `SELECT "column",type FROM `+quoted)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var column, kind string
			if err := rows.Scan(&column, &kind); err != nil {
				return nil, err
			}
			definition, err := metadata.DecodeColumn(kind)
			if err != nil {
				return nil, err
			}
			if definition.IsChemicalNameList() {
				nameLists[column] = true
			}
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		if err := rows.Close(); err != nil {
			return nil, err
		}
	}
	return r.store.pgSearchWhere(ctx, version.TableData, selectClause, query, resolve, nameLists)
}

func tableVersion(table *Table) domainsearch.TableVersion {
	version := domainsearch.TableVersion{Timestamp: table.Timestamp, Version: table.Version, TableData: table.TableData}
	if table.MetadataVersion != nil {
		version.MetadataVersion = *table.MetadataVersion
	}
	return version
}

func toDomainColumnMeta(columns []*ColumnMeta, document metadata.Document) ([]domainsearch.ColumnMeta, error) {
	countKeys := document.EntityCountColumns()
	definitions := presentationColumns(document, "")
	positions := map[string]int{}
	for _, sheet := range document.Sheets {
		for _, column := range sheet.Columns {
			if positions[column.Name] == 0 {
				positions[column.Name] = len(positions) + 1
			}
		}
	}
	columns = append([]*ColumnMeta(nil), columns...)
	sort.SliceStable(columns, func(i, j int) bool {
		left, right := positions[columns[i].Column], positions[columns[j].Column]
		if left != right {
			return right == 0 || left != 0 && left < right
		}
		return columns[i].Column < columns[j].Column
	})
	out := make([]domainsearch.ColumnMeta, len(columns))
	for i, col := range columns {
		out[i] = domainsearch.ColumnMeta{
			Column:      col.Column,
			Name:        col.Name,
			Description: col.Description,
		}
		definition, found := definitions[col.Column]
		if !found {
			var err error
			definition, err = metadata.DecodeColumn(col.Type)
			if err != nil {
				return nil, err
			}
		}
		applyColumnDefinition(&out[i], definition)
		switch col.Column {
		case countKeys["species"]:
			out[i].EntityCountKey = "species"
		case countKeys["chemical"]:
			out[i].EntityCountKey = "chemical"
		}
	}
	return out, nil
}

func presentationColumns(document metadata.Document, sheetName string) map[string]metadata.Column {
	resolved, _ := document.ResolveJoins()
	reachable := map[string]bool{}
	var visit func(string)
	visit = func(name string) {
		if reachable[name] {
			return
		}
		reachable[name] = true
		for _, sheet := range resolved.Sheets {
			if sheet.Name == name {
				for _, c := range sheet.Columns {
					if c.ExternalSheet != "" {
						visit(c.ExternalSheet)
					}
				}
			}
		}
	}
	if sheetName == "" {
		visit("main")
	}
	definitions := map[string]metadata.Column{}
	for _, sheet := range resolved.Sheets {
		if sheetName != "" && sheet.Name != sheetName {
			continue
		}
		if sheetName == "" && !reachable[sheet.Name] {
			continue
		}
		for _, c := range sheet.Columns {
			if existing, found := definitions[c.Name]; found && existing.PrimaryKey && !c.PrimaryKey {
				continue
			}
			switch {
			case sheet.Name == "structures" || c.ExternalSheet == "structures":
				c.Domain = "chemical"
			case sheet.Name == "classification" || c.ExternalSheet == "classification":
				c.Domain = "species"
			case sheet.Name == "publication" || sheet.Name == "publications" || c.ExternalSheet == "publication" || c.ExternalSheet == "publications":
				c.Domain = "publication"
			}
			definitions[c.Name] = c
		}
	}
	return definitions
}

func applyColumnPresentation(column *domainsearch.ColumnMeta, definitions map[string]metadata.Column) {
	definition, found := definitions[column.Column]
	if !found {
		return
	}
	applyColumnDefinition(column, definition)
}

func applyColumnDefinition(column *domainsearch.ColumnMeta, definition metadata.Column) {
	if definition.Label != "" {
		column.Name = definition.Label
	}
	column.Description = definition.Description
	column.DataType = definition.DataType
	column.PrimaryKey = definition.PrimaryKey
	column.Domain = definition.Domain
	column.Reference = definition.Reference
	column.FactComment = definition.FactComment
	column.Smiles = definition.Smiles
	column.ListName = definition.ListName
	column.Classification = definition.Classification
	column.LinkTemplate = definition.LinkTemplate
	column.DefaultColumn = definition.DefaultColumn
	column.Search = definition.Search
	column.ShowInResults = definition.ShowInResults
	column.ShowOnChemicalPage = definition.ShowOnChemicalPage
	column.ShowOnSpeciesPage = definition.ShowOnSpeciesPage
	column.Hidden = definition.Hidden
}

// EntityCountColumns reads the immutable definition pinned to this dataset.
// Datasets predating metadata versions retain their existing response shape.
func (s *Store) EntityCountColumns(ctx context.Context, table *Table) (map[string]string, error) {
	document, err := s.DatasetMetadata(ctx, table)
	return document.EntityCountColumns(), err
}

func (s *Store) DatasetMetadata(ctx context.Context, table *Table) (metadata.Document, error) {
	if s == nil || s.db == nil || table == nil || table.MetadataVersion == nil {
		return metadata.Document{}, nil
	}
	var raw []byte
	if err := s.db.QueryRowContext(ctx, `SELECT document FROM chemdb.metadata_versions WHERE version=$1`, *table.MetadataVersion).Scan(&raw); err != nil {
		return metadata.Document{}, err
	}
	var document metadata.Document
	if err := json.Unmarshal(raw, &document); err != nil {
		return metadata.Document{}, err
	}
	return document, nil
}
