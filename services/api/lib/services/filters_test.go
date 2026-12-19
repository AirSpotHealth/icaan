package services

import (
	"context"
	"github.com/jackc/pgx/v5"
	"net/url"
	"os"
	"testing"
	"time"
)

func TestMapFilterValidation(t *testing.T) {
	for _, q := range []string{"metric=no", "metric=", "metric=temperature&metric=co2", "co2Min=NaN", "co2Max=Infinity", "co2Min=1000&co2Max=400", "since=no", "since=2026-01-02T00:00:00Z&until=2026-01-01T00:00:00Z"} {
		v, _ := url.ParseQuery(q)
		if _, e := ParseMapFilter(v); e == nil {
			t.Fatal("accepted invalid", q)
		}
	}
	f, e := ParseMapFilter(url.Values{"co2Min": {"800"}, "co2Max": {"1000"}})
	if e != nil || !f.Active() {
		t.Fatal(e)
	}
}
func TestFiltersMatchPublicSnapshotAndTiles(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated database required")
	}
	cfg, e := pgx.ParseConfig(dsn)
	if e != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	ctx := context.Background()
	admin, e := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if e != nil {
		t.Fatal(e)
	}
	defer admin.Close(ctx)
	s, e := New(ctx, dsn)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Pool.Close()
	org, venue, private, device := testID(), testID(), testID(), testID()
	now := time.Now().UTC().Truncate(time.Second)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, e := admin.Exec(ctx, q, args...); e != nil {
			t.Fatal(e)
		}
	}
	exec("INSERT INTO app.organizations VALUES($1,'Filter fixture')", org)
	defer func() {
		admin.Exec(ctx, "DELETE FROM app.latest WHERE org_id=$1", org)
		admin.Exec(ctx, "DELETE FROM app.venues WHERE org_id=$1", org)
		admin.Exec(ctx, "DELETE FROM app.organizations WHERE id=$1", org)
	}()
	exec("INSERT INTO app.venues(id,org_id,name,location,status) VALUES($1,$2,'Filter public',ST_SetSRID(ST_MakePoint(81.123,11.123),4326),'public'),($3,$2,'Filter private',ST_SetSRID(ST_MakePoint(81.123,11.123),4326),'private')", venue, org, private)
	for _, v := range []string{venue, private} {
		exec("INSERT INTO app.latest(venue_id,org_id,device_id,event_id,observed_at,co2,revision) VALUES($1,$2,$3,$4,$5,900,1)", v, org, device, testID(), now)
	}
	b := Bounds{81.122, 11.122, 81.124, 11.124}
	f := MapFilter{Min: 800, Max: 1000}
	snap, e := s.Snapshot(ctx, b, f)
	if e != nil || len(snap.Points) != 1 || snap.Points[0].ID != venue {
		t.Fatal("filtered visibility", snap, e)
	}
	// A world tile filtered to this unique instant includes this public fixture,
	// while a disjoint CO2 range or exclusive end removes it entirely.
	since := now
	until := now.Add(time.Second)
	f.Since = &since
	f.Until = &until
	tile, e := s.Tile(ctx, 0, 0, 0, f)
	if e != nil || len(tile) == 0 {
		t.Fatal("matching tile missing", e)
	}
	// Optional metrics use the same latest observation; missing is not zero.
	for _, metric := range []string{"temperature", "humidity", "pm25"} {
		f.Metric = metric
		snap, e = s.Snapshot(ctx, b, f)
		if e != nil || len(snap.Points) != 0 {
			t.Fatal("missing metric included", metric, snap, e)
		}
	}
	exec("UPDATE app.latest SET temperature=-3.5,humidity=0,pm25=0 WHERE org_id=$1", org)
	for metric, value := range map[string]float64{"temperature": -3.5, "humidity": 0, "pm25": 0} {
		f.Metric = metric
		if !f.Active() {
			t.Fatal("selected measurement must force resync")
		}
		snap, e = s.Snapshot(ctx, b, f)
		if e != nil || len(snap.Points) != 1 || snap.Points[0].ID != venue || snap.Points[0].Value == nil || *snap.Points[0].Value != value {
			t.Fatal("metric/public isolation mismatch", metric, snap, e)
		}
		tile, e = s.Tile(ctx, 0, 0, 0, f)
		if e != nil || len(tile) == 0 {
			t.Fatal("metric tile missing", metric, e)
		}
	}
	// The newly latest reading has no temperature: don't retain an old map value.
	exec("UPDATE app.latest SET temperature=NULL WHERE venue_id=$1", venue)
	f.Metric = "temperature"
	snap, e = s.Snapshot(ctx, b, f)
	if e != nil || len(snap.Points) != 0 {
		t.Fatal("obsolete metric remains", snap, e)
	}
	tile, e = s.Tile(ctx, 0, 0, 0, f)
	if e != nil || len(tile) != 0 {
		t.Fatal("private metric or missing metric leaked", e)
	}
	f.Metric = "co2"
	snap, e = s.Snapshot(ctx, b, f)
	if e != nil || len(snap.Points) != 1 || snap.Points[0].Value != nil {
		t.Fatal("default projection changed", snap, e)
	}
	f.Min = 901
	snap, e = s.Snapshot(ctx, b, f)
	if e != nil || len(snap.Points) != 0 {
		t.Fatal("range mismatch", e)
	}
	tile, e = s.Tile(ctx, 0, 0, 0, f)
	if e != nil || len(tile) != 0 {
		t.Fatal("excluded tile nonempty", e)
	}
	f.Min = 800
	f.Until = &now
	snap, e = s.Snapshot(ctx, b, f)
	if e != nil || len(snap.Points) != 0 {
		t.Fatal("exclusive date boundary", e)
	}
}
