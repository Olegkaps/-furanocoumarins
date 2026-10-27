package cassandra

import (
	"context"
	"testing"
	"time"

	domainsearch "admin/internal/domain/search"
	"github.com/DATA-DOG/go-sqlmock"
	"github.com/stretchr/testify/require"
)

func TestSearchEntityGroupsRejectsRepinnedMetadataBeforeAndDuringEnrichment(t *testing.T) {
	for _, during := range []bool{false, true} {
		t.Run(map[bool]string{false: "before", true: "during"}[during], func(t *testing.T) {
			db, mock, err := sqlmock.New()
			require.NoError(t, err)
			defer db.Close()
			stamp := time.Now().UTC()
			version := domainsearch.TableVersion{Timestamp: stamp, Version: "v2", TableData: "chemdb.data", MetadataVersion: 7}
			expectActive := func(pin int64) {
				mock.ExpectQuery("SELECT created_at,name,version,table_meta,table_data,table_species,is_ok,is_active,metadata_version").WillReturnRows(sqlmock.NewRows([]string{"created_at", "name", "version", "table_meta", "table_data", "table_species", "is_ok", "is_active", "metadata_version"}).AddRow(stamp, "dataset", "v2", "chemdb.meta", "chemdb.data", "chemdb.species", true, true, pin))
			}
			if during {
				expectActive(7)
				mock.ExpectQuery("SELECT document FROM chemdb.metadata_versions").WithArgs(int64(7)).WillReturnRows(sqlmock.NewRows([]string{"document"}).AddRow(`{"sheets":[]}`))
			}
			expectActive(8)
			groups, err := NewPostgresStore(db).SearchEntityGroups(context.Background(), version, []map[string]any{{"id": "one"}})
			require.ErrorContains(t, err, "active dataset changed")
			require.Nil(t, groups)
			require.NoError(t, mock.ExpectationsWereMet())
		})
	}
}
