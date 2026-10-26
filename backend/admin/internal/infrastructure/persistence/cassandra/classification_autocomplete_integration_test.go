//go:build integration

package cassandra

import (
	"admin/internal/autocomplete"
	"admin/internal/pkg/metadata"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"github.com/stretchr/testify/require"
	"strings"
	"testing"
	"time"
)

func TestClassificationAutocompleteConfiguredSourcesUsePinnedMetadata(t *testing.T) {
	db := postgresIntegrationDB(t)
	store := NewPostgresStore(db)
	ctx := context.Background()
	require.NoError(t, store.EnsureActivationSchema(ctx))
	stamp := time.Now().UTC().Truncate(time.Microsecond)
	suffix := fmt.Sprint(stamp.UnixMicro())
	table := &Table{Timestamp: stamp, Name: "configured classification test", Version: "v2.0", TableMeta: "chemdb.class_meta_" + suffix, TableData: "chemdb.class_data_" + suffix, TableSpecies: "chemdb.class_species_" + suffix}
	var versions []int64
	t.Cleanup(func() {
		require.NoError(t, store.CloseAutocomplete())
		_, err := db.Exec(`DELETE FROM chemdb.tables WHERE created_at=$1`, stamp)
		require.NoError(t, err)
		for _, name := range []string{table.TableMeta, table.TableData} {
			_, err = db.Exec("DROP TABLE IF EXISTS " + mustPGTable(t, name))
			require.NoError(t, err)
		}
		for _, version := range versions {
			_, err = db.Exec(`DELETE FROM chemdb.metadata_versions WHERE version=$1`, version)
			require.NoError(t, err)
		}
	})
	document := metadataFixture()
	document.SchemaVersion = 2
	configured := []metadata.GeneratedSearchColumn{}
	metaRows := [][]any{}
	definitions := []string{"id TEXT"}
	row := []any{"observation"}
	for i, source := range []string{"original", "powo", "pimenov"} {
		tag := source
		if tag == "original" {
			tag = ""
		}
		configured = append(configured, metadata.GeneratedSearchColumn{ClassificationTag: tag, Search: metadata.Presentation{Apply: true, Order: i + 1}})
		for level, rank := range []string{"species", "genus"} {
			column := metadata.Column{Name: source + "_" + rank, DataType: "text", Classification: &metadata.Classification{Level: level, Tag: tag}}
			document.Sheets[1].Columns = append(document.Sheets[1].Columns, column)
			definition, err := json.Marshal(column)
			require.NoError(t, err)
			metaRows = append(metaRows, []any{column.Name, string(definition), "", source + " " + rank})
			definitions = append(definitions, column.Name+" TEXT")
			if level == 0 {
				row = append(row, "archangelica")
			} else {
				row = append(row, "Angelica")
			}
		}
	}
	document.GeneratedSearchColumns = &configured
	document = document.NormalizePresentation()
	var base int64
	latest, err := store.LatestMetadata(ctx)
	if err == nil {
		base = latest.Version
	} else {
		require.ErrorIs(t, err, sql.ErrNoRows)
	}
	pinned, err := store.SaveMetadata(ctx, base, document, "configured-search-test")
	require.NoError(t, err)
	versions = append(versions, pinned.Version)
	table.MetadataVersion = &pinned.Version
	reserved, err := store.pgReserveTable(table)
	require.NoError(t, err)
	require.True(t, reserved)
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableMeta, []string{"column TEXT", "type TEXT", "description TEXT", "show_name TEXT"}, []string{"column"}, metaRows))
	require.NoError(t, store.pgCreateAndBatchInsert(table.TableData, definitions, []string{"id"}, [][]any{row}))
	_, err = db.Exec(`UPDATE chemdb.tables SET is_active=false WHERE is_active`)
	require.NoError(t, err)
	_, err = db.Exec(`UPDATE chemdb.tables SET is_active=true,is_ok=true WHERE created_at=$1`, stamp)
	require.NoError(t, err)

	// Publishing a new definition cannot change an already imported dataset.
	disabled := []metadata.GeneratedSearchColumn{}
	document.GeneratedSearchColumns = &disabled
	newer, err := store.SaveMetadata(ctx, pinned.Version, document, "configured-search-test")
	require.NoError(t, err)
	versions = append(versions, newer.Version)
	public, err := NewSearchReader(store).FetchMetadata(nil)
	require.NoError(t, err)
	require.NotNil(t, public.GeneratedSearchColumns)
	require.Len(t, *public.GeneratedSearchColumns, 3)
	require.Len(t, public.Metadata, 6, "generated IDs must never enter physical search metadata")
	require.NoError(t, store.prepareAutocomplete(ctx, nil))
	for _, column := range *public.GeneratedSearchColumns {
		got, err := store.Autocomplete(ctx, "Angelica archangelica", []string{column.Column}, 20, true)
		require.NoError(t, err)
		require.Len(t, got, 1)
		require.Equal(t, column.Column, got[0].Column)
		require.Equal(t, column.SpeciesColumn, got[0].Conditions[0].Column)
		require.Equal(t, column.GenusColumn, got[0].Conditions[1].Column)
		physical, err := store.Autocomplete(ctx, "Angelica", []string{column.GenusColumn}, 20, true)
		require.NoError(t, err)
		require.Empty(t, physical, "generated visibility must not enable physical search")
	}

	// A new dataset pinned to the explicit empty list exposes no generated fields.
	_, err = db.Exec(`UPDATE chemdb.tables SET metadata_version=$1,version='configured-disabled' WHERE created_at=$2`, newer.Version, stamp)
	require.NoError(t, err)
	public, err = NewSearchReader(store).FetchMetadata(nil)
	require.NoError(t, err)
	require.NotNil(t, public.GeneratedSearchColumns)
	require.Empty(t, *public.GeneratedSearchColumns)
	require.NoError(t, store.prepareAutocomplete(ctx, nil))
	got, err := store.Autocomplete(ctx, "Angelica", nil, 20, true)
	require.NoError(t, err)
	require.Empty(t, got)
}

func TestClassificationAutocompleteActualPairs(t *testing.T) {
	db := postgresIntegrationDB(t)
	store := NewPostgresStore(db)
	ctx := context.Background()
	suffix := fmt.Sprint(time.Now().UnixNano())
	data := "chemdb.class_data_" + suffix
	meta := "chemdb.class_meta_" + suffix
	t.Cleanup(func() {
		for _, name := range []string{data, meta} {
			_, err := db.Exec("DROP TABLE IF EXISTS " + mustPGTable(t, name))
			require.NoError(t, err)
		}
	})
	require.NoError(t, store.pgCreateAndBatchInsert(meta, []string{"column TEXT", "type TEXT", "show_name TEXT"}, []string{"column"}, [][]any{{"species", `{"name":"species","data_type":"text","classification":{"level":0},"search":{"apply":true,"order":1}}`, "Species"}, {"genus", `{"name":"genus","data_type":"set","classification":{"level":1},"search":{"apply":true,"order":2}}`, "Genus"}}))
	require.NoError(t, store.pgCreateAndBatchInsert(data, []string{"id TEXT", "species TEXT", "genus SET<TEXT>"}, []string{"id"}, [][]any{
		{"1", "archangelica", []string{"Angelica"}},
		{"2", "graveolens", []string{"Ruta"}},
		{"3", "Angelica sylvestris", []string{"Angelica"}},
		{"4", "archangelica", []string{"Angelica"}},
		{"5", "  o'brienii  ", []string{" Testus "}},
		{"6", "", []string{"Unknown"}},
		{"7", "lonely", []string{}},
		{"8", "graveolens", []string{"Angelica"}},
		{"10", "  ", []string{"Blankus"}},
		{"11", " heracleum ", []string{"Heracleum"}},
		{"12", "sphondylium", []string{"Heracleum"}},
	}))
	_, err := db.Exec("INSERT INTO " + mustPGTable(t, data) + " (id,genus) VALUES ('9',ARRAY['Nullus'])")
	require.NoError(t, err)
	entries, columns, err := store.autocompleteEntries(ctx, data, meta)
	require.NoError(t, err)
	require.Contains(t, columns, classificationAutocompleteColumn)
	index, err := autocomplete.New(ctx, entries, columns)
	require.NoError(t, err)
	defer index.Close()
	scoped, err := index.SearchColumns([]string{classificationAutocompleteColumn})
	require.NoError(t, err)
	require.Equal(t, []string{classificationAutocompleteColumn}, scoped)
	search := func(q string) []autocomplete.Suggestion {
		got, err := index.Search(ctx, q, scoped, 20)
		require.NoError(t, err)
		return got
	}
	got := search("ANGELCA archangelica")
	require.Len(t, got, 1)
	require.Equal(t, "Angelica archangelica", got[0].Value)
	require.Equal(t, []autocomplete.Condition{{Column: "species", DataType: "text", Value: "archangelica"}, {Column: "genus", DataType: "set", Value: "Angelica"}}, got[0].Conditions)
	require.Empty(t, search("Ruta archangelica"))
	// The same epithet belongs to distinct genera. Each suggestion must retain
	// both source conditions, and those conditions must select its actual row.
	got = search("graveolens")
	require.Len(t, got, 2)
	for _, suggestion := range got {
		require.Len(t, suggestion.Conditions, 2)
		parts := make([]string, 0, 2)
		for _, condition := range suggestion.Conditions {
			operator := "="
			if condition.DataType == "set" {
				operator = "CONTAINS"
			}
			parts = append(parts, condition.Column+" "+operator+" '"+strings.ReplaceAll(condition.Value, "'", "''")+"'")
		}
		rows, err := store.pgSearchWhere(ctx, data, "id", strings.Join(parts, " AND "), nil)
		require.NoError(t, err)
		require.Len(t, rows, 1)
		expectedID := map[string]string{"Ruta graveolens": "2", "Angelica graveolens": "8"}[suggestion.Value]
		require.NotEmpty(t, expectedID)
		require.Equal(t, expectedID, rows[0]["id"])
	}
	for _, query := range []string{"Nullus", "Unknown", "Blankus", "lonely"} {
		require.Empty(t, search(query), "incomplete pairs must not generate suggestions")
	}
	got = search("Heracleum")
	require.Len(t, got, 1)
	require.Equal(t, "Heracleum sphondylium", got[0].Value)
	require.Len(t, got[0].Conditions, 2)
	// Bare genus searches remain available through the physical genus column.
	genera, err := index.Search(ctx, "Heracleum", []string{"genus"}, 20)
	require.NoError(t, err)
	require.Len(t, genera, 1)
	require.Equal(t, "Heracleum", genera[0].Value)
	got = search("sylvestris")
	require.Len(t, got, 1)
	require.Equal(t, "Angelica sylvestris", got[0].Value)
	got = search("Testus")
	require.Len(t, got, 1)
	require.Equal(t, "Testus o'brienii", got[0].Value)
	require.Len(t, got[0].Conditions, 2)
	require.Equal(t, " Testus ", got[0].Conditions[1].Value)
	require.Equal(t, "  o'brienii  ", got[0].Conditions[0].Value)
}
