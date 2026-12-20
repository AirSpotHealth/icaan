package services

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgconn"
)

type SensorAssignment struct {
	Previous    *string    `json:"previousVenueId"`
	Venue       *string    `json:"venueId"`
	Name        *string    `json:"name"`
	Latitude    *float64   `json:"latitude"`
	Longitude   *float64   `json:"longitude"`
	Effective   *time.Time `json:"effectiveAt"`
	AutoPublish bool       `json:"autoPublish"`
}

func (a SensorAssignment) Valid() bool {
	if a.Previous != nil && !UUID(*a.Previous) {
		return false
	}
	if a.Venue != nil {
		return UUID(*a.Venue) && a.Name == nil && a.Latitude == nil && a.Longitude == nil
	}
	if a.Name == nil || a.Latitude == nil || a.Longitude == nil {
		return false
	}
	name := strings.TrimSpace(*a.Name)
	return utf8.RuneCountInString(name) >= 2 && utf8.RuneCountInString(name) <= 120 && !strings.ContainsRune(name, 0) && *a.Latitude >= -85.051128 && *a.Latitude <= 85.051128 && *a.Longitude >= -180 && *a.Longitude <= 180
}

func (s *Store) SensorSetup(ctx context.Context, subject, org, device string, change *SensorAssignment) (json.RawMessage, error) {
	if !UUID(subject) || !UUID(org) || !UUID(device) {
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
	var result json.RawMessage
	if change == nil {
		err = tx.QueryRow(ctx, "SELECT app.sensor_setup($1,$2)", org, device).Scan(&result)
	} else {
		if !change.Valid() {
			return nil, ErrInvalidSelection
		}
		if change.Name != nil {
			*change.Name = strings.TrimSpace(*change.Name)
		}
		err = tx.QueryRow(ctx, "SELECT jsonb_build_object('venueId',app.configure_sensor($1,$2,$3,$4,$5,$6,$7,$8,$9))", org, device, change.Previous, change.Venue, change.Name, change.Latitude, change.Longitude, change.Effective, change.AutoPublish).Scan(&result)
	}
	if err != nil {
		var pg *pgconn.PgError
		if errors.As(err, &pg) {
			switch pg.Code {
			case "42501":
				return nil, ErrForbidden
			case "P0001", "23P01":
				return nil, ErrConflict
			case "22023":
				return nil, ErrInvalidSelection
			}
		}
		return nil, err
	}
	return result, tx.Commit(ctx)
}
