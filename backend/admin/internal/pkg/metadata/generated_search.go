package metadata

import (
	"encoding/hex"
	"fmt"
)

// A nil document setting preserves historical automatic pairing. An explicit
// empty list disables generated search columns without changing physical data.
type GeneratedSearchColumn struct {
	ClassificationTag string       `json:"classification_tag"`
	Search            Presentation `json:"search"`
	Label             string       `json:"label,omitempty"`
}

type ResolvedGeneratedSearchColumn struct {
	Column            string       `json:"column"`
	GenusColumn       string       `json:"genus_column"`
	SpeciesColumn     string       `json:"species_column"`
	ShowName          string       `json:"show_name"`
	Search            Presentation `json:"search"`
	ClassificationTag string       `json:"classification_tag"`
}

func ClassificationTag(tag string) string {
	if tag == "default" || tag == "original" {
		return ""
	}
	return tag
}

// ResolveGeneratedSearchColumns pairs visible physical ranks within a source.
// Physical search flags are independent of the generated column's search flag.
func (d Document) ResolveGeneratedSearchColumns(columns []Column) ([]ResolvedGeneratedSearchColumn, error) {
	issues := &ValidationError{}
	resolved := d.resolveGeneratedSearchColumns(columns, issues)
	return resolved, issues.err()
}

func (d Document) resolveGeneratedSearchColumns(columns []Column, issues *ValidationError) []ResolvedGeneratedSearchColumn {
	if d.GeneratedSearchColumns == nil {
		return nil
	}
	ranks := map[string][2][]string{}
	for _, column := range columns {
		if column.Hidden || column.Classification == nil || column.Classification.Level < 0 || column.Classification.Level > 1 {
			continue
		}
		tag := ClassificationTag(column.Classification.Tag)
		pair := ranks[tag]
		level := column.Classification.Level
		pair[level] = append(pair[level], column.Name)
		ranks[tag] = pair
	}
	resolved := make([]ResolvedGeneratedSearchColumn, 0, len(*d.GeneratedSearchColumns))
	tags, orders := map[string]int{}, map[int]int{}
	for i, configured := range *d.GeneratedSearchColumns {
		tag := ClassificationTag(configured.ClassificationTag)
		if other, ok := tags[tag]; ok {
			err := fmt.Errorf("generated search columns require unique sources: classification tag %q repeats source %q", configured.ClassificationTag, (*d.GeneratedSearchColumns)[other].ClassificationTag)
			issues.add([]any{"generated_search_columns", i, "classification_tag"}, err)
			issues.add([]any{"generated_search_columns", other, "classification_tag"}, err)
		}
		if configured.Search.Order < 1 {
			issues.add([]any{"generated_search_columns", i, "search", "order"}, fmt.Errorf("generated search columns require positive search orders; got %d", configured.Search.Order))
		}
		if other, ok := orders[configured.Search.Order]; configured.Search.Apply && ok {
			err := fmt.Errorf("generated search columns require distinct enabled search orders: order %d is shared by sources %q and %q", configured.Search.Order, (*d.GeneratedSearchColumns)[other].ClassificationTag, configured.ClassificationTag)
			issues.add([]any{"generated_search_columns", i, "search", "order"}, err)
			issues.add([]any{"generated_search_columns", other, "search", "order"}, err)
		}
		tags[tag] = i
		if !configured.Search.Apply {
			continue
		}
		orders[configured.Search.Order] = i
		pair := ranks[tag]
		if len(pair[0]) != 1 || len(pair[1]) != 1 {
			issues.add([]any{"generated_search_columns", i, "classification_tag"}, fmt.Errorf("generated search source %q has %d visible species rank 0 columns and %d visible genus rank 1 columns in the joined columns; exactly one of each is required", configured.ClassificationTag, len(pair[0]), len(pair[1])))
			continue
		}
		label := configured.Label
		if label == "" {
			source := tag
			if source == "" {
				source = "original"
			}
			label = "genus + species (" + source + ")"
		}
		resolved = append(resolved, ResolvedGeneratedSearchColumn{
			Column:      "__classification_name_" + hex.EncodeToString([]byte(tag)),
			GenusColumn: pair[1][0], SpeciesColumn: pair[0][0], ShowName: label,
			Search: configured.Search, ClassificationTag: tag,
		})
	}
	return resolved
}
