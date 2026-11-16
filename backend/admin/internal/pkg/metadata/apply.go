package metadata

import (
	"fmt"
	"reflect"
)

// ApplyIncompatibilities compares the import-time meaning of two definitions.
// View settings can change in place; anything that changes stored values or
// identities requires a fresh workbook import.
func ApplyIncompatibilities(current, next Document) []string {
	if !current.Importable || len(current.LegacyMetadata) != 0 {
		return []string{"The active dataset has no complete import definition; reimport its workbook first."}
	}
	current, oldErr := current.ResolveJoins()
	next, newErr := next.ResolveJoins()
	if oldErr != nil || newErr != nil {
		return []string{"The dataset's join definition cannot be resolved; reimport its workbook first."}
	}
	reasons := []string{}
	oldSheets := map[string]Sheet{}
	for _, sheet := range current.Sheets {
		oldSheets[sheet.Name] = sheet
	}
	for _, sheet := range next.Sheets {
		old, exists := oldSheets[sheet.Name]
		if !exists {
			reasons = append(reasons, fmt.Sprintf("Group %s was added; reimport the workbook.", sheet.Name))
			continue
		}
		delete(oldSheets, sheet.Name)
		if !reflect.DeepEqual(old.SourceSheets, sheet.SourceSheets) {
			reasons = append(reasons, fmt.Sprintf("Group %s changed its worksheet mapping; reimport the workbook.", sheet.Name))
		}
		columns := map[string]Column{}
		for _, c := range old.Columns {
			columns[c.Name] = applyStorageColumn(old.Name, c)
		}
		for _, c := range sheet.Columns {
			previous, found := columns[c.Name]
			if !found {
				reasons = append(reasons, fmt.Sprintf("Column %s.%s was added; reimport the workbook.", sheet.Name, c.Name))
				continue
			}
			delete(columns, c.Name)
			if !reflect.DeepEqual(previous, applyStorageColumn(sheet.Name, c)) {
				reasons = append(reasons, fmt.Sprintf("Column %s.%s changed its type, key, join, preprocessing or scientific semantics; reimport the workbook.", sheet.Name, c.Name))
			}
		}
		for _, c := range old.Columns {
			if _, removed := columns[c.Name]; removed {
				reasons = append(reasons, fmt.Sprintf("Column %s.%s was removed; reimport the workbook.", sheet.Name, c.Name))
			}
		}
	}
	for _, sheet := range current.Sheets {
		if _, removed := oldSheets[sheet.Name]; removed {
			reasons = append(reasons, fmt.Sprintf("Group %s was removed; reimport the workbook.", sheet.Name))
		}
	}
	return reasons
}

func applyStorageColumn(sheet string, c Column) Column {
	c.Label, c.Description, c.LinkTemplate = "", "", ""
	c.Example, c.SetChoices, c.LegacyFlags = nil, nil, nil
	c.Hidden, c.FactComment = false, false
	c.Search, c.ShowInResults, c.ShowOnChemicalPage, c.ShowOnSpeciesPage = Presentation{}, Presentation{}, Presentation{}, Presentation{}
	if domain := inferredDomain(sheet, c.ExternalSheet); domain != "" {
		c.Domain = domain
	}
	return c
}
