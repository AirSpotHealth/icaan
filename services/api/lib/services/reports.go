package services

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgconn"
)

type ReportInput struct {
	VenueID  string `json:"venueId"`
	Revision int64  `json:"revision"`
	Reason   string `json:"reason"`
}

func (s *Store) ReportReading(ctx context.Context, input ReportInput) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, "SELECT app.report_reading($1,$2,$3)", input.VenueID, input.Revision, input.Reason).Scan(&ok)
	return ok, err
}
func (s *Store) ReviewReports(ctx context.Context, subject, checkID string) (json.RawMessage, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return nil, err
	}
	var out json.RawMessage
	if checkID == "" {
		err = tx.QueryRow(ctx, "SELECT app.open_reports()").Scan(&out)
	} else {
		err = tx.QueryRow(ctx, "SELECT jsonb_build_object('updated',app.check_report($1))", checkID).Scan(&out)
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "42501" {
		return nil, ErrForbidden
	}
	if err != nil {
		return nil, err
	}
	return out, tx.Commit(ctx)
}
