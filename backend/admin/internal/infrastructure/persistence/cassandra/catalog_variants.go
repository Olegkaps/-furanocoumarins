package cassandra

import (
	"strconv"
	"strings"

	"admin/internal/autocomplete"
	"admin/internal/pkg/metadata"
)

type CatalogMatch struct {
	Value  string `json:"value"`
	Column string `json:"column"`
	Label  string `json:"label"`
	Rank   *int   `json:"rank,omitempty"`
	Tag    string `json:"tag,omitempty"`
}

func catalogChemicalName(column CatalogColumn, primary string) bool {
	return column.Column != primary && !column.Smiles && (column.ListName || catalogChemicalNameColumn.MatchString(column.Column) || catalogNameColumn.MatchString(column.Column) || strings.Contains(strings.ToLower(column.Name), "trivial name"))
}

func catalogSearchColumns(kind, primary string, columns []CatalogColumn) []CatalogColumn {
	selected := []CatalogColumn{}
	for _, column := range columns {
		if kind == "chemicals" && catalogChemicalName(column, primary) || kind == "species" && column.Classification != nil && !column.Smiles {
			selected = append(selected, column)
		}
	}
	return selected
}

func catalogColumnValues(item map[string]any, column CatalogColumn) []string {
	values := []string{}
	switch value := item[column.Column].(type) {
	case string:
		values = append(values, value)
	case []any:
		for _, member := range value {
			if text, ok := member.(string); ok {
				values = append(values, text)
			}
		}
	}
	if column.DataType != "set" && column.Classification == nil {
		aliases := []string{}
		for _, value := range values {
			aliases = append(aliases, metadata.ChemicalNames(value)...)
		}
		values = aliases
	}
	out, seen := []string{}, map[string]bool{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" && !seen[value] {
			seen[value] = true
			out = append(out, value)
		}
	}
	return out
}

// This same extraction gives the builder's fields and the page's match labels.
// Internal field names contain only column/slot numbers, never source paths.
func catalogVariants(kind, primary string, columns []CatalogColumn, item map[string]any) map[string]CatalogMatch {
	matches := map[string]CatalogMatch{}
	metas := []autocomplete.Suggestion{}
	positions := map[string]int{}
	for n, column := range catalogSearchColumns(kind, primary, columns) {
		positions[column.Column] = n
		label := column.Name
		if label == "" {
			label = column.Column
		}
		for slot, value := range catalogColumnValues(item, column) {
			match := CatalogMatch{Value: value, Column: column.Column, Label: label}
			if column.Classification != nil {
				rank := column.Classification.Level
				match.Rank = &rank
				match.Tag = column.Classification.Tag
			}
			matches["v"+strconv.Itoa(n)+"_"+strconv.Itoa(slot)] = match
		}
		metas = append(metas, autocomplete.Suggestion{Column: column.Column, ShowName: label, DataType: column.DataType, Classification: column.Classification, Search: metadata.Presentation{Apply: true}})
	}
	if kind != "species" {
		return matches
	}
	for _, pair := range classificationAutocompletePairs(metas) {
		species := CatalogColumn{Column: pair[0].Column, DataType: pair[0].DataType, Classification: pair[0].Classification}
		genus := CatalogColumn{Column: pair[1].Column, DataType: pair[1].DataType, Classification: pair[1].Classification}
		for g, genusValue := range catalogColumnValues(item, genus) {
			for s, speciesValue := range catalogColumnValues(item, species) {
				if strings.EqualFold(genusValue, speciesValue) {
					continue
				}
				value := speciesValue
				if !strings.HasPrefix(strings.ToLower(value), strings.ToLower(genusValue)+" ") {
					value = genusValue + " " + value
				}
				field := "f" + strconv.Itoa(positions[species.Column]) + "_" + strconv.Itoa(g) + "_" + strconv.Itoa(s)
				matches[field] = CatalogMatch{Value: value, Column: genus.Column + "+" + species.Column, Label: pair[1].ShowName + " + " + pair[0].ShowName, Tag: pair[0].Classification.Tag}
			}
		}
	}
	return matches
}

func catalogVariantValues(variants map[string]CatalogMatch) map[string]string {
	values := make(map[string]string, len(variants))
	for field, match := range variants {
		values[field] = match.Value
	}
	return values
}
