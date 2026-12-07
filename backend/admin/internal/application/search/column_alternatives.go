package search

import (
	"fmt"
	"strings"

	domainsearch "admin/internal/domain/search"
	"admin/internal/pkg/metadata"
	"admin/internal/pkg/searchquery"
)

// linkedColumnAlternatives changes one column throughout the expression and
// keeps every other predicate intact. Offers are never executed here.
func linkedColumnAlternatives(query string, groups []metadata.ColumnGroup, columns []domainsearch.ColumnMeta) []domainsearch.ColumnAlternative {
	expr, err := searchquery.Parse(query)
	if err != nil {
		return nil
	}
	byName := map[string]domainsearch.ColumnMeta{}
	for _, column := range columns {
		byName[column.Column] = column
	}
	seen := map[string]bool{}
	var result []domainsearch.ColumnAlternative
	for _, group := range groups {
		for _, from := range group.Columns {
			_, sourceOK := byName[from]
			if !sourceOK || !containsColumn(expr, from) {
				continue
			}
			for _, to := range group.Columns {
				_, targetOK := byName[to]
				key := from + "\x00" + to
				if !targetOK || from == to || seen[key] {
					continue
				}
				candidate := formatAlternative(expr, from, to)
				if ValidateRequest(candidate, columns) != nil {
					continue
				}
				seen[key] = true
				result = append(result, domainsearch.ColumnAlternative{Group: group.Name, From: from, To: to, Query: candidate})
			}
		}
	}
	return result
}

func containsColumn(expr *searchquery.Expression, name string) bool {
	if expr.Left == nil {
		return expr.Column == name
	}
	return containsColumn(expr.Left, name) || containsColumn(expr.Right, name)
}

func formatAlternative(expr *searchquery.Expression, from, to string) string {
	if expr.Left != nil {
		return "(" + formatAlternative(expr.Left, from, to) + " " + expr.Operator + " " + formatAlternative(expr.Right, from, to) + ")"
	}
	column := expr.Column
	if column == from {
		column = to
	}
	operator := expr.Operator
	if operator == "SUBSTRUCTURE" {
		flags := []string{}
		for i, flag := range expr.StructureFlags {
			if flag {
				flags = append(flags, []string{"bonds", "hetero", "stereo"}[i])
			}
		}
		if len(flags) != 0 {
			operator += "[" + strings.Join(flags, ",") + "]"
		}
	}
	return fmt.Sprintf("%s %s '%s'", column, operator, strings.ReplaceAll(expr.Value, "'", "''"))
}
