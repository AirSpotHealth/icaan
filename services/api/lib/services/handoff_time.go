package services

import (
	"strings"
	"time"
	_ "time/tzdata" // The minimal production image need not contain the IANA database.
)

// Flutter emits a local ISO wall time for a chart point, even when the user
// selected it months ago. Resolve the offset at that instant, never at upload.
func handoffTime(raw, zone string, records []HandoffRecord, co2 *float64) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t, nil
	}
	const layout = "2006-01-02T15:04:05"
	wall, err := time.Parse(layout, raw)
	if err != nil || zone == "" || zone == "Local" || len(zone) > 64 || strings.Contains(zone, "..") {
		return time.Time{}, ErrInvalidHandoff
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		return time.Time{}, ErrInvalidHandoff
	}
	// Check the offsets on either side of a clock change. Skip nonexistent
	// times and use the app's epoch milliseconds only to resolve a repeated hour.
	candidates := map[int64]time.Time{}
	for _, hours := range []int{-24, 0, 24} {
		_, offset := wall.Add(time.Duration(hours) * time.Hour).In(loc).Zone()
		candidate := wall.Add(-time.Duration(offset) * time.Second)
		if candidate.In(loc).Format(layout) == wall.Format(layout) {
			candidates[candidate.UnixMilli()] = candidate
		}
	}
	if len(candidates) == 1 {
		for _, t := range candidates {
			return t, nil
		}
	}
	if len(candidates) > 1 && co2 != nil {
		var matched time.Time
		for _, r := range records {
			if t, ok := candidates[r.TS]; ok && r.CO2 == *co2 {
				if !matched.IsZero() && !matched.Equal(t) {
					return time.Time{}, ErrInvalidHandoff
				}
				matched = t
			}
		}
		if !matched.IsZero() {
			return matched, nil
		}
	}
	return time.Time{}, ErrInvalidHandoff
}
