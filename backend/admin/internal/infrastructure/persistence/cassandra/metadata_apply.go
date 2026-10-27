package cassandra

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"admin/internal/pkg/metadata"
)

type MetadataApplyTarget struct {
	Timestamp       time.Time `json:"timestamp"`
	MetadataVersion int64     `json:"metadata_version"`
}

type MetadataApplyTable struct {
	MetadataApplyTarget
	Name string `json:"name"`
}

type MetadataApplyCheck struct {
	CanApply    bool                `json:"can_apply"`
	Reasons     []string            `json:"reasons"`
	ActiveTable *MetadataApplyTable `json:"active_table,omitempty"`
}

type MetadataApplyError struct{ Check MetadataApplyCheck }

func (e *MetadataApplyError) Error() string {
	return "metadata cannot be applied to the checked active dataset; check compatibility again"
}

// CheckMetadataApply is advisory. SaveMetadata rechecks in its publication
// transaction while holding the same active-dataset lock as activation/deletion.
func (s *Store) CheckMetadataApply(ctx context.Context, document metadata.Document) (MetadataApplyCheck, error) {
	if s == nil || s.db == nil {
		return MetadataApplyCheck{}, ErrNotConfigured
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return MetadataApplyCheck{}, err
	}
	defer func() { _ = tx.Rollback() }()
	check, _, err := checkMetadataApply(ctx, tx, document)
	return check, err
}

func checkMetadataApply(ctx context.Context, tx *sql.Tx, document metadata.Document) (MetadataApplyCheck, *Table, error) {
	check := MetadataApplyCheck{Reasons: []string{}}
	table := new(Table)
	var raw []byte
	err := tx.QueryRowContext(ctx, `SELECT t.created_at,t.name,t.table_meta,t.table_data,t.table_species,t.metadata_version,v.document FROM chemdb.tables t LEFT JOIN chemdb.metadata_versions v ON v.version=t.metadata_version WHERE t.is_active AND t.is_ok`).Scan(&table.Timestamp, &table.Name, &table.TableMeta, &table.TableData, &table.TableSpecies, &table.MetadataVersion, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		check.Reasons = append(check.Reasons, "There is no active ready dataset.")
		return check, nil, nil
	}
	if err != nil {
		return check, nil, err
	}
	check.ActiveTable = &MetadataApplyTable{Name: table.Name, MetadataApplyTarget: MetadataApplyTarget{Timestamp: table.Timestamp}}
	if table.MetadataVersion == nil {
		check.Reasons = append(check.Reasons, "The active dataset has no pinned import definition; reimport its workbook first.")
		return check, table, nil
	}
	check.ActiveTable.MetadataVersion = *table.MetadataVersion
	var current metadata.Document
	if err := json.Unmarshal(raw, &current); err != nil {
		return check, table, err
	}
	check.Reasons = metadata.ApplyIncompatibilities(current, document)
	if len(check.Reasons) > 0 {
		return check, table, nil
	}
	catalog, err := pgTable(SourceCatalogName(table.TableData))
	if err != nil {
		return check, table, err
	}
	exists, err := migrationTableExists(ctx, tx, catalog)
	if err != nil {
		return check, table, err
	}
	if !exists {
		check.Reasons = append(check.Reasons, "The active dataset has no complete source catalog; reimport its workbook first.")
		return check, table, nil
	}
	for _, sheet := range current.Sheets {
		var physical, primary string
		err := tx.QueryRowContext(ctx, `SELECT physical_table,primary_column FROM `+catalog+` WHERE virtual_name=$1`, sheet.Name).Scan(&physical, &primary)
		if errors.Is(err, sql.ErrNoRows) {
			check.Reasons = append(check.Reasons, fmt.Sprintf("Group %s has no stored source table; reimport the workbook.", sheet.Name))
			continue
		}
		if err != nil {
			return check, table, err
		}
		if err := ValidateSourceTable(table.TableData, table.TableSpecies, sheet.Name, physical); err != nil {
			return check, table, err
		}
		for _, c := range sheet.Columns {
			if c.PrimaryKey && c.Name != primary {
				check.Reasons = append(check.Reasons, fmt.Sprintf("Group %s has a different stored primary key; reimport the workbook.", sheet.Name))
			}
		}
		missing, err := incompatiblePhysicalColumns(ctx, tx, physical, sheet.Columns)
		if err != nil {
			return check, table, err
		}
		check.Reasons = append(check.Reasons, missing...)
	}
	joined := []metadata.Column{}
	for _, c := range presentationColumns(current, "") {
		joined = append(joined, c)
	}
	missing, err := incompatiblePhysicalColumns(ctx, tx, table.TableData, joined)
	if err != nil {
		return check, table, err
	}
	check.Reasons = append(check.Reasons, missing...)
	check.CanApply = len(check.Reasons) == 0
	return check, table, nil
}

func incompatiblePhysicalColumns(ctx context.Context, tx *sql.Tx, table string, columns []metadata.Column) ([]string, error) {
	quoted, err := pgTable(table)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT attname,format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid=to_regclass($1) AND attnum>0 AND NOT attisdropped`, quoted)
	if err != nil {
		return nil, err
	}
	physical := map[string]string{}
	for rows.Next() {
		var name, kind string
		if err := rows.Scan(&name, &kind); err != nil {
			_ = rows.Close()
			return nil, err
		}
		physical[name] = kind
	}
	if err := closeMigrationRows(rows); err != nil {
		return nil, err
	}
	reasons := []string{}
	for _, c := range columns {
		expected := "text"
		if c.DataType == "set" {
			expected = "text[]"
		}
		if physical[c.Name] != expected {
			reasons = append(reasons, fmt.Sprintf("Stored column %s.%s does not have the expected %s type; reimport the workbook.", table, c.Name, expected))
		}
	}
	return reasons, nil
}

// refreshAppliedMetadata changes only metadata copies, not scientific tables.
// Readers of raw joined/source metadata and pinned-definition readers therefore
// see the same generation after the transaction commits.
func refreshAppliedMetadata(ctx context.Context, tx *sql.Tx, table *Table, document metadata.Document) error {
	name, err := pgTable(table.TableMeta)
	if err != nil {
		return err
	}
	for _, c := range presentationColumns(document, "") {
		raw, err := json.Marshal(c)
		if err != nil {
			return err
		}
		label := c.Label
		if label == "" {
			label = c.Name
		}
		result, err := tx.ExecContext(ctx, `UPDATE `+name+` SET type=$1,description=$2,show_name=$3 WHERE "column"=$4`, string(raw), c.Description, label, c.Name)
		if err != nil {
			return err
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if affected != 1 {
			return fmt.Errorf("stored public metadata is missing column %s", c.Name)
		}
	}
	catalog, err := pgTable(SourceCatalogName(table.TableData))
	if err != nil {
		return err
	}
	resolved, err := document.ResolveJoins()
	if err != nil {
		return err
	}
	for _, sheet := range resolved.Sheets {
		raw, err := json.Marshal(sheet.Columns)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE `+catalog+` SET columns_json=$1 WHERE virtual_name=$2`, string(raw), sheet.Name); err != nil {
			return err
		}
	}
	return nil
}
