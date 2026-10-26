package cassandra

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"admin/internal/migration/metadatastorage"
	"admin/internal/pkg/metadata"
)

// The caller holds metadataLock in the same transaction as historical backfill.
// A cancelled or failed conversion rolls back both representations and markers.
func migrateMetadataStorage(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, `SELECT version FROM chemdb.metadata_versions WHERE metadata_storage_version < 1 ORDER BY version`)
	if err != nil {
		return err
	}
	var versions []int64
	for rows.Next() {
		var version int64
		if err := rows.Scan(&version); err != nil {
			_ = rows.Close()
			return err
		}
		versions = append(versions, version)
	}
	if err := closeMigrationRows(rows); err != nil {
		return err
	}
	for _, version := range versions {
		var raw []byte
		if err := tx.QueryRowContext(ctx, `SELECT document FROM chemdb.metadata_versions WHERE version=$1`, version).Scan(&raw); err != nil {
			return err
		}
		document, err := metadatastorage.Document(raw)
		if err != nil {
			return fmt.Errorf("migrate metadata version %d: %w", version, err)
		}
		encoded, err := json.Marshal(document)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE chemdb.metadata_versions SET document=$1,metadata_storage_version=1 WHERE version=$2`, string(encoded), version); err != nil {
			return err
		}
	}
	rows, err = tx.QueryContext(ctx, `SELECT created_at,table_meta,table_data,metadata_version FROM chemdb.tables WHERE metadata_storage_version < 1 ORDER BY created_at`)
	if err != nil {
		return err
	}
	var datasets []Table
	for rows.Next() {
		var table Table
		if err := rows.Scan(&table.Timestamp, &table.TableMeta, &table.TableData, &table.MetadataVersion); err != nil {
			_ = rows.Close()
			return err
		}
		datasets = append(datasets, table)
	}
	if err := closeMigrationRows(rows); err != nil {
		return err
	}
	for _, table := range datasets {
		var document metadata.Document
		if table.MetadataVersion != nil {
			var raw []byte
			if err := tx.QueryRowContext(ctx, `SELECT document FROM chemdb.metadata_versions WHERE version=$1`, *table.MetadataVersion).Scan(&raw); err != nil {
				return err
			}
			if err := json.Unmarshal(raw, &document); err != nil {
				return err
			}
		}
		if err := migrateDatasetMetadata(ctx, tx, table, document); err != nil {
			return fmt.Errorf("migrate dataset metadata %s: %w", table.TableData, err)
		}
		if _, err := tx.ExecContext(ctx, `UPDATE chemdb.tables SET metadata_storage_version=1 WHERE created_at=$1`, table.Timestamp); err != nil {
			return err
		}
	}
	return nil
}

func closeMigrationRows(rows *sql.Rows) error {
	return errors.Join(rows.Err(), rows.Close())
}

func migrationTableExists(ctx context.Context, tx *sql.Tx, table string) (bool, error) {
	var exists bool
	err := tx.QueryRowContext(ctx, `SELECT to_regclass($1) IS NOT NULL`, table).Scan(&exists)
	return exists, err
}

func migrateDatasetMetadata(ctx context.Context, tx *sql.Tx, table Table, document metadata.Document) error {
	meta, err := pgTable(table.TableMeta)
	if err != nil {
		return err
	}
	exists, err := migrationTableExists(ctx, tx, meta)
	if err != nil {
		return err
	}
	if exists {
		if _, err := tx.ExecContext(ctx, `ALTER TABLE `+meta+` ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS show_name TEXT NOT NULL DEFAULT ''`); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT "column",COALESCE(type,''),COALESCE(description,''),COALESCE(show_name,'') FROM `+meta+` ORDER BY "column"`)
		if err != nil {
			return err
		}
		var columns []ColumnMeta
		for rows.Next() {
			var column ColumnMeta
			if err := rows.Scan(&column.Column, &column.Type, &column.Description, &column.Name); err != nil {
				_ = rows.Close()
				return err
			}
			columns = append(columns, column)
		}
		if err := closeMigrationRows(rows); err != nil {
			return err
		}
		definitions := presentationColumns(document, "")
		for position, column := range columns {
			definition, err := metadatastorage.Column(column.Column, column.Type, column.Description, column.Name)
			if pinned, found := definitions[column.Column]; found {
				definition = pinned
			} else if err != nil && (document.Importable || definition.Name == "") {
				return err
			}
			definition.NormalizePresentation(position + 1)
			raw, err := json.Marshal(definition)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE `+meta+` SET type=$1,description=$2,show_name=$3 WHERE "column"=$4`, string(raw), column.Description, column.Name, column.Column); err != nil {
				return err
			}
		}
	}
	catalog, err := pgTable(SourceCatalogName(table.TableData))
	if err != nil {
		return err
	}
	exists, err = migrationTableExists(ctx, tx, catalog)
	if err != nil || !exists {
		return err
	}
	rows, err := tx.QueryContext(ctx, `SELECT virtual_name,columns_json FROM `+catalog+` ORDER BY virtual_name`)
	if err != nil {
		return err
	}
	type source struct{ name, raw string }
	var sources []source
	for rows.Next() {
		var item source
		if err := rows.Scan(&item.name, &item.raw); err != nil {
			_ = rows.Close()
			return err
		}
		sources = append(sources, item)
	}
	if err := closeMigrationRows(rows); err != nil {
		return err
	}
	for _, source := range sources {
		columns, err := metadatastorage.Columns([]byte(source.raw))
		if err != nil && (document.Importable || len(columns) == 0) {
			return err
		}
		raw, err := json.Marshal(columns)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE `+catalog+` SET columns_json=$1 WHERE virtual_name=$2`, string(raw), source.name); err != nil {
			return err
		}
	}
	return nil
}
