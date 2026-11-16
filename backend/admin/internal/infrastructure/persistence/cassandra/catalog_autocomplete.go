package cassandra

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"strings"
	"time"

	"admin/internal/autocomplete"
	"admin/internal/pkg/metadata"
)

func (s *Store) buildCatalogAutocomplete(ctx context.Context, index *autocomplete.Index, data string) error {
	registry, err := pgTable(SourceCatalogName(data))
	if err != nil {
		return err
	}

	var exists bool
	if err = s.db.QueryRowContext(ctx, `SELECT to_regclass($1) IS NOT NULL`, registry).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return nil
	}

	rows, err := s.db.QueryContext(ctx, `SELECT physical_table,entity_kind,primary_column,columns_json FROM `+registry+` WHERE entity_kind IN ('chemicals','species')`)
	if err != nil {
		return err
	}

	// Close the catalog query before streaming scientific rows (also supports a
	// single-connection pool); these are only two small metadata records.
	catalogs := map[string]*sourceCatalog{}
	for rows.Next() {
		var kind, raw string
		catalog := &sourceCatalog{}
		if err = rows.Scan(&catalog.physical, &kind, &catalog.primary, &raw); err != nil {
			return errors.Join(err, rows.Close())
		}

		catalog.columns, err = parseCatalogColumns(raw)
		if err != nil {
			return errors.Join(err, rows.Close())
		}
		catalogs[kind] = catalog
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}

	var raw []byte
	if err = s.db.QueryRowContext(ctx, `SELECT v.document FROM chemdb.tables t JOIN chemdb.metadata_versions v ON v.version=t.metadata_version WHERE t.table_data=$1`, data).Scan(&raw); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var document metadata.Document
	if len(raw) > 0 {
		if err = json.Unmarshal(raw, &document); err != nil {
			return err
		}
	}

	for kind, catalog := range catalogs {
		virtual := map[string]string{"chemicals": "structures", "species": "classification"}[kind]
		definitions := presentationColumns(document, virtual)
		for n := range catalog.columns {
			applyColumnPresentation(&catalog.columns[n], definitions)
		}

		table, err := pgTable(catalog.physical)
		if err != nil {
			return err
		}
		primary, err := pgColumn(catalog.primary)
		if err != nil {
			return err
		}

		name, err := catalogNameExpression(kind, catalog.primary, catalog.columns)
		if err != nil {
			return err
		}

		fields := []string{}
		for _, column := range catalogSearchColumns(kind, catalog.primary, catalog.columns) {
			quoted, err := pgColumn(column.Column)
			if err != nil {
				return err
			}
			fields = append(fields, quoted)
		}

		projection := "'{}'::json"
		if len(fields) > 0 {
			projection = `(SELECT row_to_json(values_row) FROM (SELECT ` + strings.Join(fields, ",") + `) values_row)`
		}

		started, processed := time.Now(), 0
		log.Printf("catalog index start kind=%s total=unknown", kind)
		err = index.BuildCatalog(ctx, kind, func(write func([]autocomplete.CatalogEntry) error) error {
			rows, err := s.db.QueryContext(ctx, `SELECT `+primary+`,`+name+`,`+projection+` FROM `+table)
			if err != nil {
				return err
			}

			defer rows.Close()
			batch := make([]autocomplete.CatalogEntry, 0, 1000)
			for rows.Next() {
				var entry autocomplete.CatalogEntry
				var raw []byte
				if err = rows.Scan(&entry.ID, &entry.Name, &raw); err != nil {
					return err
				}

				item := map[string]any{}
				if err = json.Unmarshal(raw, &item); err != nil {
					return err
				}

				entry.Values = catalogVariantValues(catalogVariants(kind, catalog.primary, catalog.columns, item))
				batch = append(batch, entry)

				if len(batch) == cap(batch) {
					if err = write(batch); err != nil {
						return err
					}
					processed += len(batch)
					batch = batch[:0]
					log.Printf("catalog index progress kind=%s processed=%d elapsed=%s rate=%.1f/s remaining=unknown", kind, processed, time.Since(started), float64(processed)/time.Since(started).Seconds())
				}
			}

			if err = rows.Err(); err != nil {
				return err
			}
			if err = write(batch); err != nil {
				return err
			}

			processed += len(batch)
			return nil
		})
		failed := "0"
		if err != nil {
			failed = "unknown"
		}
		log.Printf("catalog index terminal kind=%s successful=%d failed=%s skipped=0 total=unknown elapsed=%s remaining=unknown error=%v", kind, processed, failed, time.Since(started), err)
		if err != nil {
			return err
		}
	}
	return nil
}
