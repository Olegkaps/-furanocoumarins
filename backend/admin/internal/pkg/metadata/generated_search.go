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
	if d.GeneratedSearchColumns == nil {
		return nil, nil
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
	tags, orders := map[string]bool{}, map[int]bool{}
	for _, configured := range *d.GeneratedSearchColumns {
		tag := ClassificationTag(configured.ClassificationTag)
		if tags[tag] || configured.Search.Order < 1 || (configured.Search.Apply && orders[configured.Search.Order]) {
			return nil, fmt.Errorf("generated search columns require unique sources and positive, distinct enabled search orders")
		}
		tags[tag] = true
		if !configured.Search.Apply {
			continue
		}
		orders[configured.Search.Order] = true
		pair := ranks[tag]
		if len(pair[0]) != 1 || len(pair[1]) != 1 {
			return nil, fmt.Errorf("generated search source %q requires one visible species rank 0 and genus rank 1 in the joined columns", configured.ClassificationTag)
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
	return resolved, nil
}
