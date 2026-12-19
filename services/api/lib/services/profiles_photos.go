package services

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"strings"
	"time"
)

const AnonymousSubject = "00000000-0000-0000-0000-000000000000"

type UserProfile struct {
	Subject     string `json:"subject"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
}

type OrgRegistrationInput struct {
	Name         string `json:"name"`
	Category     string `json:"category"`
	Website      string `json:"website"`
	Region       string `json:"region"`
	ContactEmail string `json:"contactEmail"`
	Description  string `json:"description"`
}

type PendingOrganization struct {
	ID            string    `json:"id"`
	Name          string    `json:"name"`
	Category      string    `json:"category"`
	Website       string    `json:"website"`
	Region        string    `json:"region"`
	ContactEmail  string    `json:"contactEmail"`
	Description   string    `json:"description"`
	Status        string    `json:"status"`
	CreatedAt     time.Time `json:"createdAt"`
	OwnerUsername *string   `json:"ownerUsername,omitempty"`
}

var ErrUsernameTaken = errors.New("username already taken")
var ErrNotFound = errors.New("not found")

func (s *Store) GetProfile(ctx context.Context, subject string) (*UserProfile, error) {
	if !UUID(subject) {
		return nil, ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return nil, err
	}
	var p UserProfile
	err = tx.QueryRow(ctx, "SELECT subject,username,display_name FROM app.get_my_profile()").
		Scan(&p.Subject, &p.Username, &p.DisplayName)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

func (s *Store) UpsertProfile(ctx context.Context, subject, username, displayName string) (UserProfile, error) {
	var p UserProfile
	if !UUID(subject) {
		return p, ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return p, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return p, err
	}
	err = tx.QueryRow(ctx, "SELECT subject,username,display_name FROM app.upsert_my_profile($1,$2)", username, displayName).
		Scan(&p.Subject, &p.Username, &p.DisplayName)
	if err != nil {
		if strings.Contains(err.Error(), "23505") {
			return p, ErrUsernameTaken
		}
		if strings.Contains(err.Error(), "22023") {
			return p, ErrInvalidHandoff
		}
		return p, err
	}
	return p, tx.Commit(ctx)
}

func (s *Store) RegisterOrganization(ctx context.Context, subject string, input OrgRegistrationInput) (OrganizationSummary, error) {
	var out OrganizationSummary
	if !UUID(subject) {
		return out, ErrForbidden
	}
	name := strings.TrimSpace(input.Name)
	if len(name) < 2 || len(name) > 120 {
		return out, errors.New("invalid organization name")
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return out, err
	}
	var status string
	err = tx.QueryRow(
		ctx,
		"SELECT id,name,role,status FROM app.register_organization($1,$2,$3,$4,$5,$6)",
		name, input.Category, input.Website, input.Region, input.ContactEmail, input.Description,
	).Scan(&out.ID, &out.Name, &out.Role, &status)
	if err != nil {
		if strings.Contains(err.Error(), "22023") || strings.Contains(err.Error(), "23514") {
			return out, errors.New("invalid organization name")
		}
		return out, err
	}
	out.Category = input.Category
	out.Website = strings.TrimSpace(input.Website)
	out.Region = strings.TrimSpace(input.Region)
	out.ContactEmail = strings.TrimSpace(input.ContactEmail)
	out.Description = strings.TrimSpace(input.Description)
	out.Status = status
	out.Devices = []OrgDevice{}
	out.HandoffKeys = []OrgHandoffKey{}
	return out, tx.Commit(ctx)
}

func (s *Store) PendingOrganizations(ctx context.Context, reviewerSubject string) ([]PendingOrganization, error) {
	if !UUID(reviewerSubject) {
		return nil, ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", reviewerSubject); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, "SELECT app.pending_organizations()")
	if err != nil {
		if strings.Contains(err.Error(), "42501") {
			return nil, ErrForbidden
		}
		return nil, err
	}
	defer rows.Close()
	out := []PendingOrganization{}
	for rows.Next() {
		var raw []byte
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		var item PendingOrganization
		if err = json.Unmarshal(raw, &item); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Store) ReviewOrganization(ctx context.Context, reviewerSubject, orgID, decision, note string) (bool, error) {
	if !UUID(reviewerSubject) || !UUID(orgID) {
		return false, ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", reviewerSubject); err != nil {
		return false, err
	}
	var changed bool
	err = tx.QueryRow(ctx, "SELECT app.review_organization($1,$2,$3)", orgID, decision, note).Scan(&changed)
	if err != nil {
		if strings.Contains(err.Error(), "42501") {
			return false, ErrForbidden
		}
		if strings.Contains(err.Error(), "22023") {
			return false, ErrInvalidHandoff
		}
		return false, err
	}
	return changed, tx.Commit(ctx)
}

func (s *Store) AttachSubmissionPhoto(ctx context.Context, subject, submissionID, contentType, photoHash string, data []byte) (string, error) {
	if !UUID(subject) || !UUID(submissionID) || len(data) == 0 || len(data) > 524288 {
		return "", ErrInvalidHandoff
	}
	if contentType != "image/jpeg" && contentType != "image/png" && contentType != "image/webp" {
		return "", ErrInvalidHandoff
	}
	var photoID string
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.photo_key_hash',$1,true)", photoHash); err != nil {
		return "", err
	}
	err = tx.QueryRow(
		ctx,
		"SELECT app.attach_submission_photo($1,$2,$3,$4)",
		submissionID, subject, contentType, data,
	).Scan(&photoID)
	if err != nil {
		if strings.Contains(err.Error(), "23505") {
			return "", ErrConflict
		}
		if strings.Contains(err.Error(), "22023") {
			return "", ErrNotFound
		}
		return "", err
	}
	return photoID, tx.Commit(ctx)
}

func (s *Store) GetSubmissionPhoto(ctx context.Context, subject, photoID string) (string, []byte, error) {
	if !UUID(subject) || !UUID(photoID) {
		return "", nil, ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return "", nil, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return "", nil, err
	}
	var contentType string
	var data []byte
	err = tx.QueryRow(ctx, "SELECT content_type,data FROM app.get_submission_photo($1)", photoID).
		Scan(&contentType, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, ErrNotFound
	}
	if err != nil {
		if strings.Contains(err.Error(), "42501") {
			return "", nil, ErrForbidden
		}
		return "", nil, err
	}
	return contentType, data, nil
}

func autoPublish(ctx context.Context, tx pgx.Tx, ownerID, submissionID string) (string, error) {
	if !UUID(ownerID) || !UUID(submissionID) {
		return "", ErrForbidden
	}
	var raw []byte
	if err := tx.QueryRow(ctx, "SELECT app.auto_publish_submission($1,$2)", ownerID, submissionID).Scan(&raw); err != nil {
		return "", err
	}
	var res struct {
		Status  string `json:"status"`
		VenueID string `json:"venueId"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", err
	}
	return res.VenueID, nil
}

func (s *Store) AutoApproveOrganization(ctx context.Context, orgID string) error {
	if !UUID(orgID) {
		return ErrForbidden
	}
	_, err := s.Pool.Exec(ctx, "SELECT app.auto_approve_organization($1)", orgID)
	return err
}
