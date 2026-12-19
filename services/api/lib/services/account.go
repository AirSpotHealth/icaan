package services

import "context"

type AccountStatus struct {
	CanReview bool `json:"canReview"`
}

func (s *Store) Account(ctx context.Context, subject string) (AccountStatus, error) {
	var status AccountStatus
	if !UUID(subject) {
		return status, ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return status, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return status, err
	}
	if err = tx.QueryRow(ctx, "SELECT app.is_reviewer()").Scan(&status.CanReview); err != nil {
		return status, err
	}
	return status, tx.Commit(ctx)
}
