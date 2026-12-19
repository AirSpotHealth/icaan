package services

import (
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"time"
)

var ErrInvalidCursor = errors.New("invalid submission cursor")

type submissionCursor struct {
	at time.Time
	id string
}

func parseSubmissionCursor(raw string) (submissionCursor, error) {
	if len(raw) > 128 {
		return submissionCursor{}, ErrInvalidCursor
	}
	data, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return submissionCursor{}, ErrInvalidCursor
	}
	parts := strings.Split(string(data), "|")
	if len(parts) != 2 || !UUID(parts[1]) {
		return submissionCursor{}, ErrInvalidCursor
	}
	at, err := time.Parse(time.RFC3339Nano, parts[0])
	if err != nil || at.Year() < 1970 || at.Year() > 9999 {
		return submissionCursor{}, ErrInvalidCursor
	}
	return submissionCursor{at, parts[1]}, nil
}
func submissionNextCursor(row Submission) string {
	return base64.RawURLEncoding.EncodeToString([]byte(row.CreatedAt.UTC().Format(time.RFC3339Nano) + "|" + row.ID))
}

// The cursor is only a position, never authorization. RLS scopes every page to
// the authenticated subject; an extra row establishes whether a next page exists.
func (s *Store) SubmissionPage(ctx context.Context, subject, cursor string, limit int) ([]Submission, string, error) {
	if !UUID(subject) {
		return nil, "", ErrForbidden
	}
	if limit < 1 || limit > 100 {
		return nil, "", ErrInvalidCursor
	}
	var after submissionCursor
	var err error
	if cursor != "" {
		after, err = parseSubmissionCursor(cursor)
		if err != nil {
			return nil, "", err
		}
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, "", err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return nil, "", err
	}
	query := submissionSelect
	args := []any{limit + 1}
	if cursor != "" {
		query += " WHERE (created_at,id)<($2::timestamptz,$3::uuid)"
		args = append(args, after.at, after.id)
	}
	query += " ORDER BY created_at DESC,id DESC LIMIT $1"
	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return nil, "", err
	}
	out, err := scanSubmissions(rows)
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(out) > limit {
		out = out[:limit]
		next = submissionNextCursor(out[len(out)-1])
	}
	return out, next, tx.Commit(ctx)
}
