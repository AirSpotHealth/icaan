package services

import (
	"context"
	"errors"
	"github.com/jackc/pgx/v5/pgconn"
	"time"
)

type Approval struct {
	DeviceID   string    `json:"deviceId"`
	ObservedAt time.Time `json:"observedAt"`
}
type ApprovalResult struct {
	Revision int64 `json:"revision"`
	Changed  bool  `json:"changed"`
}

func (s *Store) Approve(ctx context.Context, p Principal, event string, observed time.Time) (ApprovalResult, error) {
	var out ApprovalResult
	if p.Subject == "" {
		return out, ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.org_id',$1,true),set_config('app.actor_id',$2,true)", p.OrgID, p.Subject); err != nil {
		return out, err
	}
	err = tx.QueryRow(ctx, "SELECT * FROM app.approve_measurement($1,$2,$3)", p.DeviceID, event, observed).Scan(&out.Revision, &out.Changed)
	if err != nil {
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Code == "42501" {
			return out, ErrForbidden
		}
		return out, err
	}
	return out, tx.Commit(ctx)
}
