package create_test

import (
	"fmt"

	appcreate "admin/internal/application/create"
	"admin/internal/infrastructure/logging"
	"admin/internal/infrastructure/persistence/cassandra"
	"admin/internal/migration/metadatastorage"
	"admin/internal/pkg/metadata"
	"github.com/xuri/excelize/v2"
)

// Historical workbook declarations are fixture shorthand only. The code under
// test receives the same structured metadata document as the HTTP import path.
func fixtureMetadata(file *excelize.File, metaSheet string) (metadata.Document, error) {
	rows, err := file.GetRows(metaSheet)
	if err != nil {
		return metadata.Document{}, err
	}
	document := metadata.Document{SchemaVersion: 1, Importable: true}
	indices := map[string]int{}
	for _, row := range rows[1:] {
		if len(row) < 3 || row[0] != "__LIST__" {
			continue
		}
		index, exists := indices[row[2]]
		if !exists {
			index = len(document.Sheets)
			indices[row[2]] = index
			document.Sheets = append(document.Sheets, metadata.Sheet{Name: row[2]})
		}
		document.Sheets[index].SourceSheets = append(document.Sheets[index].SourceSheets, row[1])
	}
	for _, row := range rows[1:] {
		if len(row) < 2 || row[0] == "__LIST__" {
			continue
		}
		index, exists := indices[row[0]]
		if !exists {
			return document, fmt.Errorf("fixture names unknown sheet %s", row[0])
		}
		for len(row) < 5 {
			row = append(row, "")
		}
		column, err := metadatastorage.LegacyColumn(row)
		if err != nil {
			return document, err
		}
		document.Sheets[index].Columns = append(document.Sheets[index].Columns, column)
	}
	return document.NormalizePresentation(), nil
}

func importFixtureTable(store interface {
	WithImporter(func(cassandra.TableImporter) error) error
}, file *excelize.File, metaSheet, name string, log logging.Logger) (string, error) {
	document, err := fixtureMetadata(file, metaSheet)
	if err != nil {
		return "", err
	}
	return appcreate.ImportTableWithMetadata(store, file, document, 1, name, log)
}
