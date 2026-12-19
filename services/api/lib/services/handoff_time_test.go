package services

import (
	"testing"
	"time"
)

func TestHandoffTime(t *testing.T) {
	ppm := 723.0
	for _, tc := range []struct{ raw, zone, want string }{
		{"2026-12-19T12:34:56.789", "Australia/Sydney", "2026-12-19T01:34:56.789Z"},
		{"2026-06-19T12:34:56.123", "Australia/Sydney", "2026-06-19T02:34:56.123Z"},
		{"2026-12-19T12:34:56.000", "Asia/Kathmandu", "2026-12-19T06:49:56Z"},
		{"2026-12-19T12:34:56.123-05:00", "Australia/Sydney", "2026-12-19T17:34:56.123Z"},
		{"2026-12-19T12:34:56Z", "", "2026-12-19T12:34:56Z"},
		{"2026-12-19T12:34:56.000", "", ""},
		{"2026-12-19T12:34:56.000", "Local", ""},
		{"2026-02-30T12:34:56.000", "UTC", ""},
		{"2026-12-19T12:34:56.000", "Unknown/Nowhere", ""},
		{"2026-03-08T02:30:00", "America/New_York", ""},
		{"2026-11-01T01:30:00", "America/New_York", ""},
	} {
		got, err := handoffTime(tc.raw, tc.zone, nil, &ppm)
		if tc.want == "" {
			if err != ErrInvalidHandoff {
				t.Errorf("accepted %q %q", tc.raw, tc.zone)
			}
			continue
		}
		if err != nil || got.UTC().Format(time.RFC3339Nano) != tc.want {
			t.Errorf("%v: got %v %v", tc, got, err)
		}
	}
	first := time.Date(2026, 11, 1, 5, 30, 0, 0, time.UTC)
	second := first.Add(time.Hour)
	records := []HandoffRecord{{first.UnixMilli(), 700}, {second.UnixMilli(), ppm}}
	got, err := handoffTime("2026-11-01T01:30:00.000", "America/New_York", records, &ppm)
	if err != nil || !got.Equal(second) {
		t.Fatal("lost the selected fall-back reading", got, err)
	}
	records[0].CO2 = ppm
	if _, err = handoffTime("2026-11-01T01:30:00.000", "America/New_York", records, &ppm); err != ErrInvalidHandoff {
		t.Fatal("guessed an ambiguous time")
	}
}
