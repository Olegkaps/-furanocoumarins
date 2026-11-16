package cassandra

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	domainsearch "admin/internal/domain/search"
	"admin/internal/pkg/metadata"
	"admin/internal/pkg/searchquery"
)

// SearchChemicalAlternatives explains an empty observation search using stored
// chemical families. Other filters never restrict these whole-dataset hints.
func (s *Store) SearchChemicalAlternatives(ctx context.Context, version domainsearch.TableVersion, query string) (*domainsearch.ChemicalAlternatives, error) {
	if s == nil || s.db == nil {
		return nil, nil
	}
	expression, err := searchquery.Parse(query)
	if err != nil {
		return nil, nil // The normal search owns query validation.
	}

	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	table, document, catalog, err := chemicalFamilySnapshot(ctx, tx)
	if errors.Is(err, ErrCatalogUnavailable) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !tableVersion(table).Equal(version) {
		return nil, fmt.Errorf("active dataset changed; retry search")
	}

	projected, eligible := chemicalHintExpression(expression, catalog.columns)
	if !eligible || projected == nil {
		return nil, nil
	}

	nameLists := map[string]bool{}
	for _, column := range catalog.columns {
		if (metadata.Column{Name: column.Column, DataType: column.DataType, Domain: column.Domain}).IsChemicalNameList() {
			nameLists[column.Column] = true
		}
	}

	where, args, err := pgExpressionWhere(projected, nil, nameLists)
	if err != nil {
		return nil, err
	}

	physical, err := pgTable(catalog.physical)
	if err != nil {
		return nil, err
	}
	primary, err := pgColumn(catalog.primary)
	if err != nil {
		return nil, err
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT row_to_json(source_row)::text
		FROM `+physical+` source_row
		WHERE `+where+`
		ORDER BY `+primary, args...)
	if err != nil {
		return nil, err
	}

	matched, err := decodeEntityRows(rows)
	if err != nil {
		return nil, err
	}

	result, err := chemicalAlternativesTx(ctx, tx, table, document, catalog, matched)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}

	latest, err := s.pgGetActiveTable(nil)
	if err != nil {
		return nil, err
	}
	if !tableVersion(latest).Equal(version) {
		return nil, fmt.Errorf("active dataset changed; retry search")
	}
	return result, nil
}

// A dropped branch is absent, never TRUE. An OR may retain a supported
// chemical alternative; an unsupported conjunct still disables that subtree.
func chemicalHintExpression(expression *searchquery.Expression, columns []CatalogColumn) (*searchquery.Expression, bool) {
	if expression.Left != nil {
		left, leftOK := chemicalHintExpression(expression.Left, columns)
		right, rightOK := chemicalHintExpression(expression.Right, columns)
		if !leftOK || !rightOK {
			if expression.Operator != "OR" {
				return nil, false
			}
			if !leftOK {
				left = nil
			}
			if !rightOK {
				right = nil
			}
			if left == nil && right == nil {
				return nil, false
			}
		}

		if left == nil {
			return right, true
		}

		if right == nil {
			return left, true
		}
		return &searchquery.Expression{Left: left, Right: right, Operator: expression.Operator}, true
	}

	for _, column := range columns {
		if column.Column != expression.Column {
			continue
		}

		nameList := (metadata.Column{Name: column.Column, DataType: column.DataType, Domain: column.Domain}).IsChemicalNameList()
		eligible := column.DataType == "text" && (expression.Operator == "=" || expression.Operator == "CONTAINS" && nameList)
		if !eligible {
			return nil, false
		}
		return expression, true
	}
	return nil, true
}

func chemicalAlternativesTx(ctx context.Context, tx *sql.Tx, table *Table, document metadata.Document, catalog *sourceCatalog, matched []map[string]any) (*domainsearch.ChemicalAlternatives, error) {
	matchedIDs := map[string]bool{}
	for _, row := range matched {
		id, _ := row[catalog.primary].(string)
		matchedIDs[id] = true
	}

	result := &domainsearch.ChemicalAlternatives{PrimaryColumn: catalog.primary, PlanarColumn: document.EntityCountColumns()["chemical"], Columns: catalog.columns}
	seen := map[string]bool{}
	for _, row := range matched {
		id, _ := row[catalog.primary].(string)
		group, _ := row[result.PlanarColumn].(string)
		if !configuredCountValue(group) || seen[group] {
			continue
		}

		seen[group] = true
		family, err := chemicalStereoisomersTx(ctx, tx, table, document, catalog, id)
		if err != nil {
			return nil, err
		}

		alternative := chemicalAlternativeFamily(family, matchedIDs)
		if len(alternative.Items) > 0 {
			result.Families = append(result.Families, alternative)
		}
	}

	if len(result.Families) == 0 {
		return nil, nil
	}
	return result, nil
}

func chemicalAlternativeFamily(family *StereoisomerFamily, matchedIDs map[string]bool) domainsearch.ChemicalAlternativeFamily {
	result := domainsearch.ChemicalAlternativeFamily{PlanarID: family.GroupValue, MatchedIDs: []string{}, Items: []map[string]any{}}
	for _, member := range family.Items {
		if member.ID == family.GroupValue {
			result.Representative = member.Item
		}

		if matchedIDs[member.ID] {
			result.MatchedIDs = append(result.MatchedIDs, member.ID)
		} else if member.HasObservations {
			result.Items = append(result.Items, member.Item)
		}
	}
	return result
}
