package cassandra

import (
	"context"
	"database/sql"
	"encoding/base64"
	"regexp"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/stretchr/testify/require"
)

func TestCreateSavedSearchCleansExpiredRowsAndUsesCalendarExpiry(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	expiresAt := time.Date(2028, 4, 30, 12, 0, 0, 0, time.UTC)
	mock.ExpectBegin()
	mock.ExpectExec(`SELECT pg_advisory_xact_lock\(\$1\)`).
		WithArgs(savedSearchCreationLock).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`WITH targets AS`).WithArgs(sqlmock.AnyArg(), savedSearchRecordBytes).
		WillReturnRows(sqlmock.NewRows([]string{"bytes"}).AddRow(9000))
	mock.ExpectQuery(`UPDATE chemdb\.saved_search_usage`).WithArgs(int64(9000)).
		WillReturnRows(sqlmock.NewRows([]string{"active_bytes"}).AddRow(4096))
	mock.ExpectQuery(`SELECT id,expires_at\s+FROM chemdb\.saved_searches`).
		WithArgs(sqlmock.AnyArg()).WillReturnError(sql.ErrNoRows)
	mock.ExpectQuery(regexp.QuoteMeta(`INSERT INTO chemdb.saved_searches(id,state_hash,path,search,expires_at)
VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP + INTERVAL '18 months')
RETURNING expires_at`)).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg(), "/table", "?query=species%20%3D%20%27Рута%27").
		WillReturnRows(sqlmock.NewRows([]string{"expires_at"}).AddRow(expiresAt))
	mock.ExpectExec(`UPDATE chemdb\.saved_search_usage`).WithArgs(sqlmock.AnyArg()).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	record, err := NewPostgresStore(db).CreateSavedSearch(context.Background(), "/table", "?query=species%20%3D%20%27Рута%27", 1<<30)
	require.NoError(t, err)
	require.Equal(t, expiresAt, record.ExpiresAt)
	rawID, err := base64.RawURLEncoding.DecodeString(record.ID)
	require.NoError(t, err)
	require.Len(t, rawID, savedSearchIDBytes)
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestCreateSavedSearchReusesIdenticalUnexpiredStateWithoutExtendingIt(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	expiresAt := time.Date(2027, 3, 15, 12, 0, 0, 0, time.UTC)
	mock.ExpectBegin()
	mock.ExpectExec(`SELECT pg_advisory_xact_lock\(\$1\)`).
		WithArgs(savedSearchCreationLock).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`WITH targets AS`).WithArgs(sqlmock.AnyArg(), savedSearchRecordBytes).
		WillReturnRows(sqlmock.NewRows([]string{"bytes"}).AddRow(0))
	mock.ExpectQuery(`UPDATE chemdb\.saved_search_usage`).WithArgs(int64(0)).
		WillReturnRows(sqlmock.NewRows([]string{"active_bytes"}).AddRow(4096))
	mock.ExpectQuery(`SELECT id,expires_at\s+FROM chemdb\.saved_searches`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"id", "expires_at"}).AddRow("existing", expiresAt))
	mock.ExpectCommit()

	record, err := NewPostgresStore(db).CreateSavedSearch(context.Background(), "/table", "?query=x", 1<<30)
	require.NoError(t, err)
	require.Equal(t, "existing", record.ID)
	require.Equal(t, expiresAt, record.ExpiresAt)
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestCreateSavedSearchCommitsCleanupWhenCapacityRemainsFull(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	mock.ExpectBegin()
	mock.ExpectExec(`SELECT pg_advisory_xact_lock\(\$1\)`).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`WITH targets AS`).WillReturnRows(sqlmock.NewRows([]string{"bytes"}).AddRow(500))
	mock.ExpectQuery(`UPDATE chemdb\.saved_search_usage`).WithArgs(int64(500)).
		WillReturnRows(sqlmock.NewRows([]string{"active_bytes"}).AddRow(950))
	mock.ExpectQuery(`SELECT id,expires_at\s+FROM chemdb\.saved_searches`).WillReturnError(sql.ErrNoRows)
	mock.ExpectCommit()

	_, err = NewPostgresStore(db).CreateSavedSearch(context.Background(), "/table", "?query=unique", 1000)
	require.ErrorIs(t, err, ErrSavedSearchCapacity)
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestCreateSavedSearchUsesQuotaReleasedByExpiredCleanup(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	mock.ExpectBegin()
	mock.ExpectExec(`SELECT pg_advisory_xact_lock\(\$1\)`).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`WITH targets AS`).WillReturnRows(sqlmock.NewRows([]string{"bytes"}).AddRow(400))
	mock.ExpectQuery(`UPDATE chemdb\.saved_search_usage`).WithArgs(int64(400)).
		WillReturnRows(sqlmock.NewRows([]string{"active_bytes"}).AddRow(700))
	mock.ExpectQuery(`SELECT id,expires_at\s+FROM chemdb\.saved_searches`).WillReturnError(sql.ErrNoRows)
	mock.ExpectQuery(`INSERT INTO chemdb\.saved_searches`).WillReturnRows(sqlmock.NewRows([]string{"expires_at"}).AddRow(time.Now()))
	mock.ExpectExec(`UPDATE chemdb\.saved_search_usage`).WithArgs(int64(len("/table")+len("?query=x")) + savedSearchRecordBytes).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	_, err = NewPostgresStore(db).CreateSavedSearch(context.Background(), "/table", "?query=x", 1300)
	require.NoError(t, err)
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestCreateSavedSearchRollsBackLedgerWhenInsertFails(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	mock.ExpectBegin()
	mock.ExpectExec(`SELECT pg_advisory_xact_lock\(\$1\)`).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`WITH targets AS`).WillReturnRows(sqlmock.NewRows([]string{"bytes"}).AddRow(400))
	mock.ExpectQuery(`UPDATE chemdb\.saved_search_usage`).WithArgs(int64(400)).
		WillReturnRows(sqlmock.NewRows([]string{"active_bytes"}).AddRow(700))
	mock.ExpectQuery(`SELECT id,expires_at\s+FROM chemdb\.saved_searches`).WillReturnError(sql.ErrNoRows)
	mock.ExpectQuery(`INSERT INTO chemdb\.saved_searches`).WillReturnError(sql.ErrConnDone)
	mock.ExpectRollback()

	_, err = NewPostgresStore(db).CreateSavedSearch(context.Background(), "/table", "?query=x", 2000)
	require.ErrorIs(t, err, sql.ErrConnDone)
	require.NoError(t, mock.ExpectationsWereMet())
}

func TestGetSavedSearchTreatsExpiredAndMissingIDsTheSame(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	mock.ExpectQuery(`SELECT path,search,expires_at\s+FROM chemdb\.saved_searches`).
		WithArgs("expired").WillReturnError(sql.ErrNoRows)

	_, err = NewPostgresStore(db).GetSavedSearch(context.Background(), "expired")
	require.ErrorIs(t, err, sql.ErrNoRows)
	require.NoError(t, mock.ExpectationsWereMet())
}
