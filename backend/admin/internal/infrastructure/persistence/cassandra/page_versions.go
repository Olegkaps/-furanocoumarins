package cassandra

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

const pageVersionLock int64 = 684321093
const AbsentPageVersion = "absent"

func pageVersion(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

func (s *Store) GetPageVersion(ctx context.Context, name string) (string, string, error) {
	if s.db == nil {
		return "", "", ErrNotConfigured
	}
	var key string
	var saved time.Time
	err := s.db.QueryRowContext(ctx, `SELECT url,saved_at FROM chemdb.pages WHERE name=$1`, name).Scan(&key, &saved)
	if errors.Is(err, sql.ErrNoRows) {
		return "", AbsentPageVersion, nil
	}
	if err != nil {
		return "", "", err
	}
	return key, pageVersion(saved), nil
}

// CompareAndSetPage serializes page and macro changes before comparing both versions.
func (s *Store) CompareAndSetPage(ctx context.Context, name, key, expected, macroExpected, sourceName, sourceExpected string) (bool, string, error) {
	if s.db == nil {
		return false, "", ErrNotConfigured
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, "", err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock($1)`, pageVersionLock); err != nil {
		return false, "", err
	}
	version := func(n string) (string, error) {
		var saved time.Time
		e := tx.QueryRowContext(ctx, `SELECT saved_at FROM chemdb.pages WHERE name=$1`, n).Scan(&saved)
		if errors.Is(e, sql.ErrNoRows) {
			return AbsentPageVersion, nil
		}
		if e != nil {
			return "", e
		}
		return pageVersion(saved), nil
	}
	current, err := version(name)
	if err != nil {
		return false, "", err
	}
	if current != expected {
		return false, "", nil
	}
	if name != "site-markdown-macros" {
		current, err = version("site-markdown-macros")
		if err != nil {
			return false, "", err
		}
		if current != macroExpected {
			return false, "", nil
		}
	}
	if sourceName != "" {
		current, err = version(sourceName)
		if err != nil {
			return false, "", err
		}
		if current != sourceExpected {
			return false, "", nil
		}
	}
	var saved time.Time
	err = tx.QueryRowContext(ctx, `INSERT INTO chemdb.pages(name, url, saved_at)
VALUES ($1, $2, clock_timestamp())
ON CONFLICT(name) DO UPDATE
SET url = EXCLUDED.url,
    saved_at = GREATEST(clock_timestamp(), chemdb.pages.saved_at + interval '1 microsecond')
RETURNING saved_at`, name, key).Scan(&saved)
	if err != nil {
		return false, "", err
	}
	if err = tx.Commit(); err != nil {
		return false, "", err
	}
	return true, pageVersion(saved), nil
}
