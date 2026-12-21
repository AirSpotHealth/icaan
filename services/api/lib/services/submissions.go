package services

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"math"
	"strings"
	"time"
)

var ErrInvalidRevision = errors.New("reading cannot be revised")
var ErrAlreadyRevised = errors.New("reading already revised")

var ErrInvalidSelection = errors.New("selected location unavailable")

type Submission struct {
	RevisesID        *string   `json:"revisesId,omitempty"`
	RevisedByID      *string   `json:"revisedById,omitempty"`
	PublishedVenueID *string   `json:"publishedVenueId,omitempty"`
	VenueID          *string   `json:"venueId,omitempty"`
	ID               string    `json:"id"`
	Name             string    `json:"name"`
	Address          string    `json:"address"`
	PlaceType        *string   `json:"placeType,omitempty"`
	Latitude         float64   `json:"latitude"`
	Longitude        float64   `json:"longitude"`
	CO2              *float64  `json:"co2,omitempty"`
	Temperature      *float64  `json:"temperature,omitempty"`
	Humidity         *float64  `json:"humidity,omitempty"`
	PM25             *float64  `json:"pm25,omitempty"`
	ObservedAt       time.Time `json:"observedAt"`
	Instrument       string    `json:"instrument"`
	Notes            string    `json:"notes"`
	ReviewNote       string    `json:"reviewNote"`
	Status           string    `json:"status,omitempty"`
	CreatedAt        time.Time `json:"createdAt,omitempty"`
}

func (s Submission) Valid(now time.Time) bool {
	hasMetric := s.CO2 != nil || s.Temperature != nil || s.Humidity != nil || s.PM25 != nil
	validType := s.PlaceType == nil || ValidPlaceType(*s.PlaceType)
	return hasMetric && validType && s.RevisedByID == nil && (s.RevisesID == nil || (UUID(*s.RevisesID) && *s.RevisesID != s.ID)) && s.PublishedVenueID == nil && (s.VenueID == nil || UUID(*s.VenueID)) && validOptionalMetric(s.CO2, 0, 100000) && validOptionalMetric(s.Temperature, -80, 100) && validOptionalMetric(s.Humidity, 0, 100) && validOptionalMetric(s.PM25, 0, 10000) && UUID(s.ID) && len(strings.TrimSpace(s.Name)) > 0 && len(s.Name) <= 160 && len(s.Address) <= 300 && len(s.Instrument) <= 160 && len(s.Notes) <= 1000 && math.Abs(s.Latitude) <= 90 && math.Abs(s.Longitude) <= 180 && !s.ObservedAt.Before(now.Add(-364*24*time.Hour)) && !s.ObservedAt.After(now.Add(5*time.Minute)) && s.Status == "" && s.ReviewNote == "" && s.CreatedAt.IsZero()
}

func validOptionalMetric(v *float64, min, max float64) bool {
	return v == nil || (!math.IsNaN(*v) && !math.IsInf(*v, 0) && *v >= min && *v <= max)
}

const submissionSelect = `SELECT id,name,address,place_type,latitude,longitude,co2,observed_at,instrument,notes,status,created_at,temperature,humidity,pm25,review_note,existing_venue,published_venue,revises_id,(SELECT child.id FROM app.submissions child WHERE child.subject=app.submissions.subject AND child.revises_id=app.submissions.id) AS revised_by_id FROM app.submissions`

func (s *Store) Submissions(ctx context.Context, subject string, input *Submission) ([]Submission, error) {
	return s.SaveSubmission(ctx, subject, input, false)
}

func (s *Store) SaveSubmission(ctx context.Context, subject string, input *Submission, publish bool) ([]Submission, error) {
	var inserted bool
	if input == nil {
		rows, _, err := s.SubmissionPage(ctx, subject, "", 100)
		return rows, err
	}
	out := []Submission{}
	if !UUID(subject) {
		return out, ErrForbidden
	}
	tx, e := s.Pool.Begin(ctx)
	if e != nil {
		return out, e
	}
	defer tx.Rollback(ctx)
	if _, e = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); e != nil {
		return out, e
	}
	if input != nil {
		if !input.Valid(time.Now()) {
			return out, errors.New("invalid submission")
		}
		if err := checkWindow(ctx, tx, input.ObservedAt); err != nil {
			return out, err
		}
		if input.VenueID != nil {
			var available bool
			e = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM app.public_latest() WHERE id=$1 AND abs(latitude-$2)<0.0001 AND abs(longitude-$3)<0.0001)`, *input.VenueID, input.Latitude, input.Longitude).Scan(&available)
			if e != nil {
				return out, e
			}
			if !available {
				return out, ErrInvalidSelection
			}
		}
		// Serialize each account to enforce a durable daily write limit.
		if _, e = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", subject); e != nil {
			return out, e
		}
		if input.RevisesID != nil {
			var status string
			e = tx.QueryRow(ctx, "SELECT status FROM app.submissions WHERE subject=$1 AND id=$2", subject, *input.RevisesID).Scan(&status)
			if errors.Is(e, pgx.ErrNoRows) || (e == nil && status != "rejected") {
				return out, ErrInvalidRevision
			}
			if e != nil {
				return out, e
			}
			var taken bool
			e = tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM app.submissions WHERE subject=$1 AND revises_id=$2 AND id<>$3)", subject, *input.RevisesID, input.ID).Scan(&taken)
			if e != nil {
				return out, e
			}
			if taken {
				return out, ErrAlreadyRevised
			}
		}
		var count int
		if e = tx.QueryRow(ctx, "SELECT count(*) FROM app.submissions WHERE created_at>=now()-interval '1 day' AND id<>$1", input.ID).Scan(&count); e != nil {
			return out, e
		}
		if count >= 100 {
			return out, ErrForbidden
		}
		tag, e := tx.Exec(ctx, `INSERT INTO app.submissions(id,subject,name,address,place_type,latitude,longitude,co2,observed_at,instrument,notes,temperature,humidity,pm25,existing_venue,revises_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT DO NOTHING`, input.ID, subject, input.Name, input.Address, input.PlaceType, input.Latitude, input.Longitude, input.CO2, input.ObservedAt, input.Instrument, input.Notes, input.Temperature, input.Humidity, input.PM25, input.VenueID, input.RevisesID)
		inserted = tag.RowsAffected() == 1
		if e != nil {
			return out, e
		}
	}
	query := submissionSelect + " ORDER BY created_at DESC,id LIMIT 100"
	args := []any{}
	if input != nil {
		query = submissionSelect + " WHERE id=$1"
		args = append(args, input.ID)
	}
	rows, e := tx.Query(ctx, query, args...)
	if e != nil {
		return out, e
	}
	out, e = scanSubmissions(rows)
	if e != nil {
		return out, e
	}
	if input != nil && len(out) != 1 {
		return out, ErrConflict
	}
	if input != nil && len(out) == 1 {
		old := out[0]
		old.Status = ""
		old.ReviewNote = ""
		old.CreatedAt = time.Time{}
		old.PublishedVenueID = nil
		old.RevisedByID = nil
		old.ObservedAt = old.ObservedAt.UTC()
		copy := *input
		copy.ObservedAt = copy.ObservedAt.UTC().Truncate(time.Microsecond)
		a, _ := json.Marshal(old)
		b, _ := json.Marshal(copy)
		if string(a) != string(b) {
			return out, ErrConflict
		}
	}
	if inserted && publish && input.RevisesID == nil {
		venue, err := autoPublish(ctx, tx, subject, input.ID)
		if err != nil {
			return nil, err
		}
		if venue != "" {
			out[0].PublishedVenueID = &venue
			out[0].Status = "published"
			out[0].ReviewNote = "Auto-approved"
		}
	}
	return out, tx.Commit(ctx)
}

func scanSubmissions(rows pgx.Rows) ([]Submission, error) {
	defer rows.Close()
	out := []Submission{}
	for rows.Next() {
		var v Submission
		if err := rows.Scan(&v.ID, &v.Name, &v.Address, &v.PlaceType, &v.Latitude, &v.Longitude, &v.CO2, &v.ObservedAt, &v.Instrument, &v.Notes, &v.Status, &v.CreatedAt, &v.Temperature, &v.Humidity, &v.PM25, &v.ReviewNote, &v.VenueID, &v.PublishedVenueID, &v.RevisesID, &v.RevisedByID); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
