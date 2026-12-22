package services

import (
	"context"
	"encoding/json"
	"time"
)

type AccountSession struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Current  bool      `json:"current"`
	LastSeen time.Time `json:"lastSeen"`
}
type AccountControls struct {
	Sessions []AccountSession `json:"sessions"`
	Credit   bool             `json:"credit"`
	Blocked  string           `json:"-"`
}

func (s *Store) accountQuery(ctx context.Context, subject, query string, out any, args ...any) error {
	if !UUID(subject) || subject == AnonymousSubject {
		return ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return err
	}
	if err = tx.QueryRow(ctx, query, args...).Scan(out); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
func (s *Store) TrackSession(ctx context.Context, subject, family string, login int64) (string, error) {
	var id *string
	err := s.accountQuery(ctx, subject, "SELECT app.account_session($1,$2)::text", &id, family, login)
	if err != nil {
		return "", err
	}
	if id == nil {
		return "", ErrForbidden
	}
	return *id, nil
}
func (s *Store) AccountAction(ctx context.Context, subject, sid, op, target string) (AccountControls, error) {
	var out AccountControls
	var raw []byte
	if !UUID(sid) || target != "" && !UUID(target) {
		return out, ErrForbidden
	}
	err := s.accountQuery(ctx, subject, "SELECT app.account_action($1,$2,nullif($3,'')::uuid)", &raw, sid, op, target)
	if err != nil {
		return out, err
	}
	if raw == nil {
		return out, ErrForbidden
	}
	var result struct {
		AccountControls
		Reason string `json:"blocked"`
	}
	if err = json.Unmarshal(raw, &result); err != nil {
		return out, err
	}
	out = result.AccountControls
	out.Blocked = result.Reason
	return out, nil
}
