package services

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgconn"
	"strings"
	"time"
)

type ReviewItem struct {
	Candidates        json.RawMessage `json:"candidates,omitempty"`
	IsAnonymous       bool            `json:"isAnonymous"`
	DeviceVerified    bool            `json:"deviceVerified"`
	SubmitterUsername *string         `json:"submitterUsername,omitempty"`
	HandoffOrgName    *string         `json:"handoffOrgName,omitempty"`
	HandoffDeviceID   *string         `json:"handoffDeviceId,omitempty"`
	PhotoID           *string         `json:"photoId,omitempty"`
	PriorReviewNote   string          `json:"priorReviewNote,omitempty"`
	Submission
	Subject string `json:"subject"`
}
type reviewCursor struct {
	at          time.Time
	subject, id string
}

func parseReviewCursor(raw string) (reviewCursor, error) {
	if len(raw) > 192 {
		return reviewCursor{}, ErrInvalidCursor
	}
	data, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return reviewCursor{}, ErrInvalidCursor
	}
	parts := strings.Split(string(data), "|")
	if len(parts) != 3 || !UUID(parts[1]) || !UUID(parts[2]) {
		return reviewCursor{}, ErrInvalidCursor
	}
	at, err := time.Parse(time.RFC3339Nano, parts[0])
	if err != nil || at.Year() < 1970 || at.Year() > 9999 {
		return reviewCursor{}, ErrInvalidCursor
	}
	return reviewCursor{at, parts[1], parts[2]}, nil
}
func reviewNextCursor(row ReviewItem) string {
	return base64.RawURLEncoding.EncodeToString([]byte(row.CreatedAt.UTC().Format(time.RFC3339Nano) + "|" + row.Subject + "|" + row.ID))
}

// A cursor identifies a position, never permission. The database function checks
// current reviewer membership on every page, including empty or forged positions.
func (s *Store) ReviewPage(ctx context.Context, subject, cursor string, limit int) ([]ReviewItem, string, error) {
	if !UUID(subject) {
		return nil, "", ErrForbidden
	}
	if limit < 1 || limit > 100 {
		return nil, "", ErrInvalidCursor
	}
	var afterAt, afterSubject, afterID any
	if cursor != "" {
		after, err := parseReviewCursor(cursor)
		if err != nil {
			return nil, "", err
		}
		afterAt, afterSubject, afterID = after.at, after.subject, after.id
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, "", err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return nil, "", err
	}
	rows, err := tx.Query(ctx, "SELECT q FROM app.review_queue_page($1,$2,$3,$4) q", afterAt, afterSubject, afterID, limit+1)
	if err != nil {
		return nil, "", reviewPageError(err)
	}
	defer rows.Close()
	out := []ReviewItem{}
	for rows.Next() {
		var raw []byte
		var item ReviewItem
		if err = rows.Scan(&raw); err != nil {
			return nil, "", err
		}
		if err = json.Unmarshal(raw, &item); err != nil {
			return nil, "", err
		}
		out = append(out, item)
	}
	if err = rows.Err(); err != nil {
		return nil, "", reviewPageError(err)
	}
	next := ""
	if len(out) > limit {
		out = out[:limit]
		next = reviewNextCursor(out[len(out)-1])
	}
	return out, next, tx.Commit(ctx)
}
func reviewPageError(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "42501" {
		return ErrForbidden
	}
	return err
}
