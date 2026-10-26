// Package metadatastorage converts historical metadata at the one-time storage
// migration boundary. Runtime readers accept only the resulting structured JSON.
package metadatastorage

import (
	"admin/internal/pkg/metadata"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

func normalizeColumn(value map[string]json.RawMessage) error {
	if value == nil {
		return fmt.Errorf("metadata column must be an object")
	}
	for _, key := range []string{"search", "show_in_results", "show_on_chemical_page", "show_on_species_page"} {
		flag := strings.TrimSpace(string(value[key]))
		if flag == "" || flag == "true" || flag == "false" {
			setting := metadata.Presentation{Apply: flag == "true"}
			if key == "show_in_results" && len(value["result_order"]) != 0 && string(value["result_order"]) != "null" {
				if err := json.Unmarshal(value["result_order"], &setting.Order); err != nil {
					return err
				}
				setting.Order++
			}
			value[key], _ = json.Marshal(setting)
		}
	}
	delete(value, "result_order")
	return nil
}

func Document(raw []byte) (metadata.Document, error) {
	var value map[string]json.RawMessage
	if err := json.Unmarshal(raw, &value); err != nil {
		return metadata.Document{}, err
	}
	var sheets []map[string]json.RawMessage
	if err := json.Unmarshal(value["sheets"], &sheets); err != nil {
		return metadata.Document{}, err
	}
	for _, sheet := range sheets {
		var columns []map[string]json.RawMessage
		if err := json.Unmarshal(sheet["columns"], &columns); err != nil {
			return metadata.Document{}, err
		}
		for _, column := range columns {
			if err := normalizeColumn(column); err != nil {
				return metadata.Document{}, err
			}
		}
		sheet["columns"], _ = json.Marshal(columns)
	}
	value["sheets"], _ = json.Marshal(sheets)
	normalized, _ := json.Marshal(value)
	var document metadata.Document
	if err := json.Unmarshal(normalized, &document); err != nil {
		return document, err
	}
	for i := range document.Sheets {
		for j := range document.Sheets[i].Columns {
			column := &document.Sheets[i].Columns[j]
			if column.Classification != nil && (column.Classification.Level < 0 || column.Classification.Level > 9999) {
				if document.Importable {
					return document, fmt.Errorf("unsupported historical classification rank %d", column.Classification.Level)
				}
				column.Classification = nil
			}
		}
	}
	return document.NormalizePresentation(), nil
}

func Column(name, raw, description, label string) (metadata.Column, error) {
	if strings.HasPrefix(strings.TrimSpace(raw), "{") {
		var value map[string]json.RawMessage
		if err := json.Unmarshal([]byte(raw), &value); err != nil {
			return metadata.Column{}, err
		}
		if err := normalizeColumn(value); err != nil {
			return metadata.Column{}, err
		}
		encoded, _ := json.Marshal(value)
		return metadata.DecodeColumn(string(encoded))
	}
	column, err := LegacyColumn([]string{"", name, raw, description, label})
	if column.Domain == "chemical" || column.Domain == "species" {
		for _, flag := range column.LegacyFlags {
			if flag == "keycolumn" {
				column.PrimaryKey = true
			}
		}
	}
	return column, err
}

func Columns(raw []byte) ([]metadata.Column, error) {
	var items []json.RawMessage
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, err
	}
	columns := make([]metadata.Column, 0, len(items))
	var conversionErr error
	for _, item := range items {
		var c metadata.Column
		var err error
		if strings.HasPrefix(strings.TrimSpace(string(item)), "{") {
			c, err = Column("", string(item), "", "")
			if err != nil {
				return nil, err
			}
		} else {
			var row []string
			if err = json.Unmarshal(item, &row); err != nil {
				return nil, err
			}
			if len(row) < 3 {
				return nil, fmt.Errorf("invalid source column definition")
			}
			for len(row) < 5 {
				row = append(row, "")
			}
			c, err = LegacyColumn(row)
			if err != nil && c.Name == "" {
				return nil, err
			}
		}
		if err != nil {
			conversionErr = err
		}
		c.NormalizePresentation(len(columns) + 1)
		columns = append(columns, c)
	}
	return columns, conversionErr
}

var legacyToken = regexp.MustCompile(`(?:external|default|set|link)\[[^\[\]]+\]|clas\[[^\[\]]+\](?:\[[^\[\]]+\])?|ref\[\]|[^\s]+`)

func LegacyColumn(row []string) (metadata.Column, error) {
	if len(row) != 5 {
		return metadata.Column{}, fmt.Errorf("legacy metadata row requires five fields")
	}
	c := metadata.Column{Name: row[1], DataType: "text", Description: row[3], Label: row[4]}
	var conversionErr error
	for _, token := range legacyToken.FindAllString(row[2], -1) {
		switch token {
		case "primary":
			c.PrimaryKey = true
		case "search":
			c.Search.Apply = true
		case "invisible":
			c.Hidden = true
		case "SMILES", "smiles":
			c.Smiles = true
		case "list_name":
			c.ListName = true
		case "chemical":
			c.Domain = "chemical"
		case "specie":
			c.Domain = "species"
		case "publication":
			c.Domain = "publication"
		case "chemical_page":
			c.ShowOnChemicalPage.Apply = true
		case "species_page":
			c.ShowOnSpeciesPage.Apply = true
		case "ref[]":
			c.Reference = true
		case "set", "set[<>]":
			c.DataType = "set"
		case "table_chemical":
			c.Domain, c.ShowInResults.Apply = "chemical", true
		case "table_specie":
			c.Domain, c.ShowInResults.Apply = "species", true
		default:
			arg := func(prefix string) string { return strings.TrimSuffix(strings.TrimPrefix(token, prefix+"["), "]") }
			switch {
			case strings.HasPrefix(token, "external["):
				c.ExternalSheet = arg("external")
			case strings.HasPrefix(token, "default["):
				c.DefaultColumn = arg("default")
			case strings.HasPrefix(token, "link["):
				c.LinkTemplate = arg("link")
			case strings.HasPrefix(token, "set["):
				c.DataType, c.SetChoices = "set", strings.Fields(arg("set"))
			case strings.HasPrefix(token, "clas["):
				parts := strings.Split(arg("clas"), "][")
				level, err := strconv.Atoi(parts[0])
				if err != nil {
					conversionErr = err
					continue
				}
				if level < 0 || level > 9999 {
					conversionErr = fmt.Errorf("unsupported historical classification rank %d", level)
					continue
				}
				c.Classification = &metadata.Classification{Level: level}
				if len(parts) > 1 {
					c.Classification.Tag = parts[1]
				}
			case strings.HasPrefix(token, "table_"):
				c.ShowInResults.Apply = true
				if token != "table_" {
					order, err := strconv.Atoi(strings.TrimPrefix(token, "table_"))
					if err != nil {
						conversionErr = err
						continue
					}
					c.ShowInResults.Order = order + 1
				}
			default:
				c.LegacyFlags = append(c.LegacyFlags, token)
			}
		}
	}
	return c, conversionErr
}
