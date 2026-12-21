package services

import (
	"math"
	"testing"
	"time"
)

func TestValidation(t *testing.T) {
	now := time.Now()
	base := Batch{DeviceID: "00000000-0000-0000-0000-000000000001", Events: []Event{{ID: "00000000-0000-0000-0000-000000000002", ObservedAt: now, CO2: 600, Source: "test", SchemaVersion: 1}}}
	if e := base.Validate(now); e != nil {
		t.Fatal(e)
	}
	base.Events[0].ObservedAt = now.Add(-25 * time.Hour)
	if base.Validate(now) == nil {
		t.Fatal("backfill must be explicit")
	}
	base.Backfill = true
	if e := base.Validate(now); e != nil {
		t.Fatal(e)
	}
	base.Events[0].ObservedAt = now.Add(-364 * 24 * time.Hour)
	if err := base.Validate(now); err != nil {
		t.Fatal(err)
	}
	base.Events[0].ObservedAt = base.Events[0].ObservedAt.Add(-time.Second)
	if base.Validate(now) == nil {
		t.Fatal("outside backfill window")
	}
	base.Events[0].ObservedAt = now
	base.Events[0].CO2 = math.NaN()
	if base.Validate(now) == nil {
		t.Fatal("NaN accepted")
	}
}
func TestBounds(t *testing.T) {
	if !(Bounds{170, -30, -170, 30}).Valid() {
		t.Fatal("antimeridian rejected")
	}
	if (Bounds{0, 0, 1, math.NaN()}).Valid() {
		t.Fatal("NaN accepted")
	}
	if TileValid(21, 0, 0) || TileValid(1, 2, 0) {
		t.Fatal("invalid tile accepted")
	}
}
