package create

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/xuri/excelize/v2"

	appbibtex "admin/internal/application/bibtex"
	"admin/internal/infrastructure/logging"
	"admin/internal/infrastructure/persistence"
	"admin/internal/infrastructure/persistence/cassandra"
	"admin/internal/pkg/metadata"
	"admin/settings"
)

type importerStore interface {
	WithImporter(fn func(cassandra.TableImporter) error) error
}

// ImportTableWithMetadata consumes the immutable definition captured at HTTP
// admission. Later metadata saves cannot affect an already accepted workbook.
func ImportTableWithMetadata(store importerStore, file *excelize.File, document metadata.Document, version int64, name string, log logging.Logger) (string, error) {
	if err := document.Validate(); err != nil {
		return "", err
	}
	if version <= 0 {
		return "", fmt.Errorf("metadata version is required")
	}
	var message string
	document, err := document.ResolveJoins()
	if err != nil {
		return "", err
	}
	err = store.WithImporter(func(imp cassandra.TableImporter) error {
		var e error
		message, e = importDocument(imp, file, name, document, version, log)
		return e
	})
	return message, err
}

func importDocument(imp cassandra.TableImporter, file *excelize.File, name string, document metadata.Document, version int64, log logging.Logger) (string, error) {
	document = document.NormalizePresentation()
	sheets := map[string]*VirtualSheet{}
	for _, definition := range document.Sheets {
		sheet := NewVirtualSheet()
		sheet.RealSheetNames = definition.SourceSheets
		sheet.Definitions = definition.Columns
		for _, column := range definition.Columns {
			sheet.ColumnNames = append(sheet.ColumnNames, column.Name)
			if column.PrimaryKey {
				sheet.KeyColumn = column.Name
			}
		}
		if err := sheet.ReadFile(file); err != nil {
			return "", err
		}
		if err := sheet.Postprocess(); err != nil {
			return "", err
		}
		sheets[definition.Name] = sheet
	}
	public := map[string]bool{}
	var visit func(string)
	visit = func(name string) {
		if public[name] {
			return
		}
		public[name] = true
		for _, column := range sheets[name].Definitions {
			if column.ExternalSheet != "" {
				visit(column.ExternalSheet)
			}
		}
	}
	visit("main")
	var rows [][]any
	var searchColumns []string
	var reference string
	seen := map[string]bool{}
	for _, sheet := range document.Sheets {
		if !public[sheet.Name] {
			continue
		}
		for _, column := range sheet.Columns {
			if column.Search.Apply && column.ExternalSheet == "" {
				searchColumns = append(searchColumns, column.Name)
			}
			if seen[column.Name] {
				continue
			}
			seen[column.Name] = true
			if sheet.Name == "structures" || column.ExternalSheet == "structures" {
				column.Domain = "chemical"
			} else if sheet.Name == "classification" || column.ExternalSheet == "classification" {
				column.Domain = "species"
			} else if sheet.Name == "publication" || sheet.Name == "publications" || column.ExternalSheet == "publication" || column.ExternalSheet == "publications" {
				column.Domain = "publication"
			}
			column.SetChoices, column.LegacyFlags, column.Example = nil, nil, nil
			definition, err := json.Marshal(column)
			if err != nil {
				return "", err
			}
			rows = append(rows, []any{sheet.Name, column.Name, string(definition), column.Description, column.Label})
			if column.Reference {
				reference = column.Name
			}
		}
	}
	return importPrepared(imp, &cassandra.Table{Name: name, Version: settings.BackVersion, MetadataVersion: &version}, sheets, rows, searchColumns, reference, log)
}

func importPrepared(imp cassandra.TableImporter, table *cassandra.Table, parsed_meta map[string]*VirtualSheet, meta_data [][]any, searchColumns []string, ref_col string, log logging.Logger) (string, error) {
	var err error

	// insert species
	// parsed_meta[classification]
	species_sheet, ok := parsed_meta["classification"]
	if !ok {
		err = fmt.Errorf("missing classifaction in meta. Did you register this sheet as __LIST__ ?")
		return "", err
	}

	used_uuids := make(map[string]struct{}, len(species_sheet.Rows))
	id := uuid.New().String()

	sp_columns := append([]string(nil), species_sheet.ColumnCassTypes...)
	sp_columns = append(sp_columns, "uuid UUID")
	if err := validateUniqueColumnDefinitions("species", sp_columns); err != nil {
		return "", err
	}
	sp_data := make([][]any, len(species_sheet.Rows))
	i := 0
	for _, row := range species_sheet.Rows {
		for {
			if _, exists := used_uuids[id]; !exists {
				break
			}
			id = uuid.New().String()
		}

		sp_data[i] = append(row, id)
		used_uuids[id] = struct{}{}
		i++
	}

	// insert data
	// parsed_meta[main]
	main_sheet, ok := parsed_meta["main"]
	if !ok {
		err = fmt.Errorf("missing main sheet in meta. Did you register this sheet as __LIST__ ?")
		return "", err
	}

	// WARN: joins almost repeats
	// join metadata of all sheets
	data_columns := []string{"uuid UUID"}
	sheet_to_count := make(map[*VirtualSheet]int)
	sheet_to_count[main_sheet] = 0

	stack_of_lists := []*VirtualSheet{main_sheet}

	for len(stack_of_lists) > 0 {
		curr_sheet := stack_of_lists[len(stack_of_lists)-1]
		ind := sheet_to_count[curr_sheet]
		sheet_to_count[curr_sheet]++

		if len(curr_sheet.ArrangeOfExternals) <= ind {
			stack_of_lists = stack_of_lists[:len(stack_of_lists)-1]
			continue
		}

		curr_arrange := curr_sheet.ArrangeOfExternals[ind]
		if curr_arrange == "" {
			data_columns = append(data_columns, curr_sheet.ColumnCassTypes[ind])
		} else {
			next_sheet, ok := parsed_meta[curr_arrange]
			if !ok {
				err = fmt.Errorf("sheet '%s' which is used as 'external' not found", curr_arrange)
				return "", err
			}
			if _, is_used := sheet_to_count[next_sheet]; is_used {
				err = fmt.Errorf("sheet '%s' used twice or gets in cycle as 'external'", curr_arrange)
				return "", err
			}

			sheet_to_count[next_sheet] = 0
			stack_of_lists = append(stack_of_lists, next_sheet)
		}
	}
	if err := validateUniqueColumnDefinitions("data", data_columns); err != nil {
		return "", err
	}

	// WARN: joins almost repeats
	// join data of all sheets
	joined_data := [][]any{}
	var joined_row []any
	not_found_primary_key_messages := make(map[string]struct{})

	used_uuids = make(map[string]struct{}, len(main_sheet.Rows))
	id = uuid.New().String()

	for key := range main_sheet.Rows {
		joined_row = make([]any, len(data_columns))
		for {
			if _, exists := used_uuids[id]; !exists {
				break
			}
			id = uuid.New().String()
		}
		joined_row[0] = id
		used_uuids[id] = struct{}{}
		row_ind := 1

		sheet_to_count = make(map[*VirtualSheet]int)
		sheet_to_count[main_sheet] = 0

		stack_of_lists = []*VirtualSheet{main_sheet}
		stack_of_primary_keys := []string{key}

		for len(stack_of_lists) > 0 {
			curr_sheet := stack_of_lists[len(stack_of_lists)-1]
			curr_primary_key := stack_of_primary_keys[len(stack_of_primary_keys)-1]
			ind := sheet_to_count[curr_sheet]
			sheet_to_count[curr_sheet]++

			if len(curr_sheet.ArrangeOfExternals) <= ind {
				stack_of_lists = stack_of_lists[:len(stack_of_lists)-1]
				stack_of_primary_keys = stack_of_primary_keys[:len(stack_of_primary_keys)-1]
				continue
			}
			currentRow, rowExists := curr_sheet.Rows[curr_primary_key]
			if !rowExists || ind >= len(currentRow) {
				message := fmt.Sprintf("Not found primary key '%s' in sheet with key column '%s'", curr_primary_key, curr_sheet.KeyColumn)
				not_found_primary_key_messages[message] = struct{}{}
				break
			}

			curr_arrange := curr_sheet.ArrangeOfExternals[ind]
			if curr_arrange == "" {
				joined_row[row_ind] = currentRow[ind]
				row_ind++

			} else {
				next_sheet, ok := parsed_meta[curr_arrange]
				if !ok {
					err = fmt.Errorf("sheet '%s' which is used as 'external' not found", curr_arrange)
					return "", err
				}
				if _, is_used := sheet_to_count[next_sheet]; is_used {
					err = fmt.Errorf("sheet '%s' used twice or gets in cycle as 'external'", curr_arrange)
					return "", err
				}

				sheet_to_count[next_sheet] = 0
				stack_of_lists = append(stack_of_lists, next_sheet)

				next_primary_key, ok := currentRow[ind].(string)
				if !ok {
					return "", fmt.Errorf("external key in sheet %q column %q is not text", curr_arrange, curr_sheet.ColumnNames[ind])
				}
				stack_of_primary_keys = append(stack_of_primary_keys, next_primary_key)
			}
		}

		joined_data = append(joined_data, joined_row)
	}

	if len(not_found_primary_key_messages) > 0 {
		messages := make([]string, 0, len(not_found_primary_key_messages))
		for message := range not_found_primary_key_messages {
			messages = append(messages, message)
		}
		err = fmt.Errorf("%s", strings.Join(messages, "\n"))
		return "", err
	}

	data_primary_keys := []string{"uuid"}

	// All workbook metadata and joins are validated before the first Cassandra
	// mutation. Persistence failures after reserving the table intentionally leave the
	// existing observable Broken-table workflow intact.
	if err := reserveUniqueTable(imp, table, time.Now()); err != nil {
		return "", err
	}
	log.Info("reserved table records: meta=%s data=%s species=%s", table.TableMeta, table.TableData, table.TableSpecies)
	if err := imp.CreateAndBatchInsert(
		table.TableMeta,
		[]string{"sheet TEXT", "column TEXT", "type TEXT", "description TEXT", "show_name TEXT"},
		[]string{"column"},
		meta_data,
	); err != nil {
		return "", err
	}
	log.Info("inserted meta columns: count=%d", len(meta_data))
	if err := imp.CreateAndBatchInsert(table.TableSpecies, sp_columns, []string{"uuid"}, sp_data); err != nil {
		return "", err
	}
	log.Info("inserted species rows: count=%d", len(sp_data))
	err = imp.CreateAndBatchInsert(
		table.TableData,
		data_columns,
		data_primary_keys,
		joined_data,
	)
	if err != nil {
		return "", err
	}
	log.Info("inserted data rows: count=%d columns=%d", len(joined_data), len(data_columns))
	if err := saveSourceSheets(imp, table, parsed_meta); err != nil {
		return "", err
	}

	// The PostgreSQL store creates a lower-case B-tree index for text and a
	// GIN membership index for searchable sets.
	for _, column := range searchColumns {
		if !slices.ContainsFunc(data_columns, func(def string) bool { return strings.Fields(def)[0] == column }) {
			continue // searchable source-only columns are absent from the joined view
		}
		err = imp.CreateSASIIndex(table.TableData, column)
		if err != nil {
			return "", err
		}
		log.Info("created search index on column %q", column)
	}

	// Complete every reference validation before the final readiness mutation.
	// The async tracker may report Ready only after this function returns, so no
	// fallible validation may remain after SetTableOk.
	ref_ind := -1
	for i, col_def := range data_columns {
		if ref_col == strings.Split(col_def, " ")[0] {
			ref_ind = i
		}
	}

	message := "Column with type 'ref[]' not found, reference check skipped."
	if ref_ind == -1 {
		log.Warn("column with type ref[] not found, reference check skipped")
	} else {
		ids_to_check := make([]string, len(joined_data))
		for i, row := range joined_data {
			ref_id, ok := row[ref_ind].(string)
			if !ok {
				return "", fmt.Errorf("reference column %q contains a non-text value", ref_col)
			}
			ids_to_check[i] = ref_id
		}

		corr_ids, err := imp.GetArticleIds()
		if err != nil {
			return "", err
		}

		warnings := appbibtex.CheckArticleIDs(corr_ids, ids_to_check)

		if len(warnings) == 0 {
			message = "Reference check passed"
		} else {
			message = "Failed reference checks: " + strings.Join(warnings, "\n")
		}
		log.Info("reference check: warnings=%d", len(warnings))
	}

	// This is deliberately the final mutation and final external call. Once it
	// succeeds, the handler can publish Ready without disagreeing with is_ok.
	if err := imp.SetTableOk(table); err != nil {
		return "", err
	}
	return message, nil
}

func validateUniqueColumnDefinitions(scope string, definitions []string) error {
	seen := make(map[string]struct{}, len(definitions))
	for _, definition := range definitions {
		fields := strings.Fields(definition)
		if len(fields) != 2 {
			return fmt.Errorf("preflight %s column definition %q is invalid", scope, definition)
		}
		if err := cassandra.ValidateIdentifier(fields[0]); err != nil {
			return fmt.Errorf("preflight %s column: %w", scope, err)
		}
		key := strings.ToLower(fields[0])
		if _, duplicate := seen[key]; duplicate {
			return fmt.Errorf("preflight %s has duplicate column identifier %q", scope, fields[0])
		}
		seen[key] = struct{}{}
	}
	return nil
}

const tableReservationAttempts = 1024

func reserveUniqueTable(imp cassandra.TableImporter, table *cassandra.Table, base time.Time) error {
	base = base.UTC().Truncate(time.Millisecond)
	for attempt := 0; attempt < tableReservationAttempts; attempt++ {
		candidate := base.Add(time.Duration(attempt) * time.Millisecond)
		fixed := persistence.FixCassandraTimestamp(candidate.Format("2006-01-02T15:04:05.000"))
		table.Timestamp = candidate
		table.TableMeta = "chemdb.meta_" + fixed
		table.TableData = "chemdb.data_" + fixed
		table.TableSpecies = "chemdb.species_" + fixed
		applied, err := imp.ReserveTable(table)
		if err != nil {
			// A CAS transport error has an uncertain apply outcome. Never try a
			// second key, which could reserve two registry rows for one import.
			return fmt.Errorf("reserve table registry row: %w", err)
		}
		if applied {
			return nil
		}
	}
	return fmt.Errorf("cannot reserve a unique table timestamp after %d attempts", tableReservationAttempts)
}
