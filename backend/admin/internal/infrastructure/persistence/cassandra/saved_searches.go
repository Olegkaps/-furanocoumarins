package cassandra

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"time"
)

const (
	savedSearchIDBytes      = 18
	savedSearchCreationLock = 684321094
	savedSearchRecordBytes  = 512
)

const savedSearchSchema = `SELECT pg_advisory_xact_lock(%d);
CREATE TABLE IF NOT EXISTS chemdb.saved_searches (
 id text PRIMARY KEY,
 state_hash bytea NOT NULL UNIQUE,
 path text NOT NULL,
 search text NOT NULL,
 expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS saved_searches_expires_at_idx
 ON chemdb.saved_searches(expires_at);
CREATE TABLE IF NOT EXISTS chemdb.saved_search_usage (
 id boolean PRIMARY KEY DEFAULT true CHECK(id),
 active_bytes bigint NOT NULL CHECK(active_bytes >= 0),
 record_overhead_bytes bigint NOT NULL DEFAULT %d CHECK(record_overhead_bytes > 0)
);
ALTER TABLE chemdb.saved_search_usage
 ADD COLUMN IF NOT EXISTS record_overhead_bytes bigint NOT NULL DEFAULT 0;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM chemdb.saved_search_usage WHERE id) THEN
  INSERT INTO chemdb.saved_search_usage(id,active_bytes,record_overhead_bytes)
  SELECT true,COALESCE(sum(octet_length(path)+octet_length(search)+%d),0),%d
 FROM chemdb.saved_searches
  ON CONFLICT DO NOTHING;
 ELSIF EXISTS (
  SELECT 1 FROM chemdb.saved_search_usage
  WHERE id AND record_overhead_bytes <> %d
 ) THEN
  UPDATE chemdb.saved_search_usage
  SET active_bytes=(
   SELECT COALESCE(sum(octet_length(path)+octet_length(search)+%d),0)
   FROM chemdb.saved_searches
  ),record_overhead_bytes=%d
  WHERE id;
 END IF;
END $$;
ALTER TABLE chemdb.saved_search_usage
 ALTER COLUMN record_overhead_bytes SET DEFAULT %d;`

var ErrSavedSearchCapacity = errors.New("saved search storage capacity is full")

type SavedSearch struct {
	ID        string
	Path      string
	Search    string
	ExpiresAt time.Time
}

func (s *Store) CreateSavedSearch(ctx context.Context, path, search string, maxStorageBytes int64) (SavedSearch, error) {
	if s.db == nil {
		return SavedSearch{}, ErrNotConfigured
	}
	stateHash := sha256.Sum256([]byte(path + "\x00" + search))
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return SavedSearch{}, err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock($1)`, savedSearchCreationLock); err != nil {
		return SavedSearch{}, err
	}
	var deletedBytes int64
	err = tx.QueryRowContext(ctx, `WITH targets AS (
 SELECT id FROM (
  SELECT id FROM chemdb.saved_searches
  WHERE expires_at <= CURRENT_TIMESTAMP
  ORDER BY expires_at
  LIMIT 1000
 ) expired
 UNION
 SELECT id FROM chemdb.saved_searches
 WHERE state_hash=$1 AND expires_at <= CURRENT_TIMESTAMP
), deleted AS (
 DELETE FROM chemdb.saved_searches
 WHERE id IN (SELECT id FROM targets)
 RETURNING octet_length(path)+octet_length(search)+$2 AS bytes
)
SELECT COALESCE(sum(bytes),0) FROM deleted`, stateHash[:], savedSearchRecordBytes).Scan(&deletedBytes)
	if err != nil {
		return SavedSearch{}, err
	}
	var activeBytes int64
	err = tx.QueryRowContext(ctx, `UPDATE chemdb.saved_search_usage
SET active_bytes=GREATEST(active_bytes-$1,0)
WHERE id
RETURNING active_bytes`, deletedBytes).Scan(&activeBytes)
	if err != nil {
		return SavedSearch{}, err
	}
	record := SavedSearch{Path: path, Search: search}
	err = tx.QueryRowContext(ctx, `SELECT id,expires_at
FROM chemdb.saved_searches
WHERE state_hash=$1 AND expires_at > CURRENT_TIMESTAMP`, stateHash[:]).Scan(&record.ID, &record.ExpiresAt)
	if err == nil {
		if err = tx.Commit(); err != nil {
			return SavedSearch{}, err
		}
		return record, nil
	}
	if err != sql.ErrNoRows {
		return SavedSearch{}, err
	}
	recordBytes := int64(len(path)+len(search)) + savedSearchRecordBytes
	if activeBytes > maxStorageBytes || recordBytes > maxStorageBytes-activeBytes {
		if err = tx.Commit(); err != nil {
			return SavedSearch{}, err
		}
		return SavedSearch{}, ErrSavedSearchCapacity
	}
	rawID := make([]byte, savedSearchIDBytes)
	if _, err = rand.Read(rawID); err != nil {
		return SavedSearch{}, err
	}
	record.ID = base64.RawURLEncoding.EncodeToString(rawID)
	err = tx.QueryRowContext(ctx, `INSERT INTO chemdb.saved_searches(id,state_hash,path,search,expires_at)
VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP + INTERVAL '18 months')
RETURNING expires_at`, record.ID, stateHash[:], path, search).Scan(&record.ExpiresAt)
	if err != nil {
		return SavedSearch{}, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE chemdb.saved_search_usage
SET active_bytes=active_bytes+$1
WHERE id`, recordBytes); err != nil {
		return SavedSearch{}, err
	}
	return record, tx.Commit()
}

func (s *Store) GetSavedSearch(ctx context.Context, id string) (SavedSearch, error) {
	if s.db == nil {
		return SavedSearch{}, ErrNotConfigured
	}
	record := SavedSearch{ID: id}
	err := s.db.QueryRowContext(ctx, `SELECT path,search,expires_at
FROM chemdb.saved_searches
WHERE id=$1 AND expires_at > CURRENT_TIMESTAMP`, id).Scan(&record.Path, &record.Search, &record.ExpiresAt)
	if err == sql.ErrNoRows {
		return SavedSearch{}, sql.ErrNoRows
	}
	return record, err
}
