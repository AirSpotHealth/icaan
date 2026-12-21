package services

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

type Credit struct {
	OriginalSource string   `json:"originalSource,omitempty"`
	Contributor    string   `json:"contributor,omitempty"`
	Method         string   `json:"method,omitempty"`
	License        string   `json:"license,omitempty"`
	VenueSources   []string `json:"venueSources"`
}

type Contribution struct {
	ID          string    `json:"id"`
	SourceCode  string    `json:"sourceCode"`
	DeviceRef   string    `json:"deviceRef,omitempty"`
	ObservedAt  time.Time `json:"observedAt"`
	ReceivedAt  time.Time `json:"receivedAt"`
	Name        string    `json:"name"`
	PlaceType   string    `json:"placeType,omitempty"`
	Latitude    float64   `json:"latitude"`
	Longitude   float64   `json:"longitude"`
	CO2         *float64  `json:"co2,omitempty"`
	Temperature *float64  `json:"temperature,omitempty"`
	Humidity    *float64  `json:"humidity,omitempty"`
	PM25        *float64  `json:"pm25,omitempty"`
	NeedsReview bool      `json:"needsReview,omitempty"`
}

var codePattern = regexp.MustCompile("^[a-z0-9-]{1,64}$")

func (v Contribution) Valid() bool {
	if !UUID(v.ID) || v.ID != strings.ToLower(v.ID) || !codePattern.MatchString(v.SourceCode) || v.ObservedAt.IsZero() || v.ReceivedAt.IsZero() ||
		utf8.RuneCountInString(v.Name) > 160 || strings.ContainsRune(v.Name, 0) || len(v.DeviceRef) > 128 || strings.ContainsRune(v.DeviceRef, 0) ||
		(v.PlaceType != "" && !ValidPlaceType(v.PlaceType)) || v.Latitude < -85.051128 || v.Latitude > 85.051128 || v.Longitude < -180 || v.Longitude > 180 {
		return false
	}
	present := false
	for _, m := range []struct {
		v        *float64
		min, max float64
	}{{v.CO2, 0, 100000}, {v.Temperature, -80, 100}, {v.Humidity, 0, 100}, {v.PM25, 0, 10000}} {
		if m.v != nil {
			if *m.v < m.min || *m.v > m.max {
				return false
			}
			present = true
		}
	}
	return present
}

// The caller cannot supply public labels or choose an organization. Both come
// from the registry associated with the revocable key.
func (s *Store) Contribute(ctx context.Context, key string, items []Contribution) (map[string]string, error) {
	sum := sha256.Sum256([]byte(key))
	hash := hex.EncodeToString(sum[:])
	tx, e := s.Pool.Begin(ctx)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback(ctx)
	sort.SliceStable(items, func(i, j int) bool { return items[i].ObservedAt.Before(items[j].ObservedAt) })
	results := map[string]string{}
	for _, item := range items {
		item.ObservedAt = item.ObservedAt.UTC()
		item.ReceivedAt = item.ReceivedAt.UTC()
		raw, err := json.Marshal(item)
		if err != nil {
			return nil, err
		}
		var state string
		if err = tx.QueryRow(ctx, "SELECT app.contribute($1,$2::jsonb)", hash, raw).Scan(&state); err != nil {
			return nil, err
		}
		if state == "forbidden" {
			return nil, ErrForbidden
		}
		results[item.ID] = state
	}
	return results, tx.Commit(ctx)
}
