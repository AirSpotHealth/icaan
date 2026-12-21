package services

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgconn"
)

type ReviewDecision struct {
	MatchChoice string `json:"matchChoice,omitempty"`
	Subject     string `json:"subject"`
	ID          string `json:"id"`
	Decision    string `json:"decision"`
	Note        string `json:"note"`
}

func (s *Store) Review(ctx context.Context, subject string, input *ReviewDecision) (json.RawMessage, error) {
	tx, e := s.Pool.Begin(ctx)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback(ctx)
	if _, e = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); e != nil {
		return nil, e
	}
	var result []byte
	if input == nil {
		e = tx.QueryRow(ctx, "SELECT coalesce(jsonb_agg(q),'[]'::jsonb) FROM app.review_queue() q").Scan(&result)
	} else {
		if _, e = tx.Exec(ctx, "SELECT set_config('app.match_choice',$1,true)", input.MatchChoice); e != nil {
			return nil, e
		}
		e = tx.QueryRow(ctx, "SELECT app.review_submission($1,$2,$3,$4)", input.Subject, input.ID, input.Decision, input.Note).Scan(&result)
	}
	if e != nil {
		var pg *pgconn.PgError
		if errors.As(e, &pg) {
			if pg.Code == "42501" {
				return nil, ErrForbidden
			}
			if pg.Code == "23505" {
				return nil, ErrConflict
			}
		}
		return nil, e
	}
	return result, tx.Commit(ctx)
}
