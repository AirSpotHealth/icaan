package services

import (
	"errors"
	"math"
	"regexp"
	"time"
)

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func UUID(s string) bool { return uuidPattern.MatchString(s) }

func ValidPlaceType(s string) bool {
	switch s {
	case "healthcare", "education", "library", "office", "food_drink",
		"retail", "transport", "fitness", "entertainment", "beauticians", "other":
		return true
	default:
		return false
	}
}

type Event struct {
	ID            string    `json:"id"`
	ObservedAt    time.Time `json:"observedAt"`
	CO2           float64   `json:"co2"`
	Temperature   *float64  `json:"temperature,omitempty"`
	Humidity      *float64  `json:"humidity,omitempty"`
	PM25          *float64  `json:"pm25,omitempty"`
	Source        string    `json:"source"`
	SchemaVersion int       `json:"schemaVersion"`
	QualityFlags  []string  `json:"qualityFlags"`
}
type Batch struct {
	DeviceID string  `json:"deviceId"`
	Events   []Event `json:"events"`
	Backfill bool    `json:"backfill"`
}
type Result struct {
	Skipped    int   `json:"skipped"`
	Accepted   int   `json:"accepted"`
	Duplicates int   `json:"duplicates"`
	Revision   int64 `json:"revision"`
}
type Principal struct{ DeviceID, OrgID, Subject string }
type Point struct {
	Value      *float64   `json:"value,omitempty"`
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Address    string     `json:"address"`
	Longitude  float64    `json:"longitude"`
	Latitude   float64    `json:"latitude"`
	CO2        *float64   `json:"co2,omitempty"`
	ObservedAt *time.Time `json:"observedAt,omitempty"`
	Revision   int64      `json:"revision"`
}
type VenueDetail struct {
	SummaryHour *time.Time `json:"summaryHour,omitempty"`
	Credit      *Credit    `json:"credit,omitempty"`
	Point
	Temperature *float64 `json:"temperature,omitempty"`
	Humidity    *float64 `json:"humidity,omitempty"`
	PM25        *float64 `json:"pm25,omitempty"`
	PlaceType   *string  `json:"placeType,omitempty"`
}
type Snapshot struct {
	Revision  int64   `json:"revision"`
	Points    []Point `json:"points"`
	Truncated bool    `json:"truncated"`
}
type HistoryPoint struct {
	Temperature      *float64  `json:"temperature,omitempty"`
	TemperatureCount int64     `json:"temperatureCount,omitempty"`
	Humidity         *float64  `json:"humidity,omitempty"`
	HumidityCount    int64     `json:"humidityCount,omitempty"`
	PM25             *float64  `json:"pm25,omitempty"`
	PM25Count        int64     `json:"pm25Count,omitempty"`
	Time             time.Time `json:"time"`
	CO2              *float64  `json:"co2,omitempty"`
	Count            int64     `json:"count"`
}
type Bounds struct{ West, South, East, North float64 }

func (b Bounds) Valid() bool {
	for _, v := range []float64{b.West, b.South, b.East, b.North} {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return false
		}
	}
	return b.West >= -180 && b.West <= 180 && b.East >= -180 && b.East <= 180 && b.South >= -90 && b.North <= 90 && b.South < b.North && b.West != b.East
}
func (b Batch) Validate(now time.Time) error {
	if !UUID(b.DeviceID) || len(b.Events) == 0 || len(b.Events) > 500 {
		return errors.New("deviceId and 1–500 events required")
	}
	seen := map[string]bool{}
	for _, e := range b.Events {
		if !UUID(e.ID) || seen[e.ID] {
			return errors.New("event IDs must be distinct UUIDs")
		}
		seen[e.ID] = true
		if e.SchemaVersion != 1 || e.Source == "" || len(e.Source) > 64 || len(e.QualityFlags) > 16 {
			return errors.New("invalid metadata")
		}
		for _, f := range e.QualityFlags {
			if len(f) > 64 {
				return errors.New("invalid quality flag")
			}
		}
		if e.ObservedAt.Before(now.Add(-364*24*time.Hour)) || e.ObservedAt.After(now.Add(5*time.Minute)) {
			return errors.New("timestamp outside online ingestion window")
		}
		if !b.Backfill && e.ObservedAt.Before(now.Add(-24*time.Hour)) {
			return errors.New("older readings require backfill=true")
		}
		if math.IsNaN(e.CO2) || math.IsInf(e.CO2, 0) || e.CO2 < 0 || e.CO2 > 100000 {
			return errors.New("co2 must be 0–100000 ppm")
		}
		for _, r := range []struct {
			p         *float64
			low, high float64
		}{{e.Temperature, -100, 150}, {e.Humidity, 0, 100}, {e.PM25, 0, 100000}} {
			if r.p != nil && (math.IsNaN(*r.p) || math.IsInf(*r.p, 0) || *r.p < r.low || *r.p > r.high) {
				return errors.New("invalid metric; units are Celsius, percent and µg/m³")
			}
		}
	}
	return nil
}
