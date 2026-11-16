package cassandra

import (
	"context"

	"github.com/lib/pq"
)

// PageStatus checks only stored PostgreSQL page mappings, without reading S3.
func (s *Store) PageStatus(ctx context.Context, names []string) (map[string]bool, error) {
	if s == nil || s.db == nil {
		return nil, ErrNotConfigured
	}
	status := make(map[string]bool, len(names))
	for _, name := range names {
		status[name] = false
	}
	if len(names) == 0 {
		return status, nil
	}

	rows, err := s.db.QueryContext(ctx, `SELECT name FROM chemdb.pages WHERE name=ANY($1) AND url<>''`, pq.Array(names))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		status[name] = true
	}
	return status, rows.Err()
}
