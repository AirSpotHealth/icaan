package services

import (
	"context"
	"crypto/rand"
	"fmt"
	"github.com/jackc/pgx/v5"
	"os"
	"testing"
	"time"
)

func testID() string {
	b := make([]byte, 16)
	rand.Read(b)
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
func TestIngestionIsolationAndHistory(t *testing.T) {
	url := os.Getenv("INTEGRATION_DATABASE_URL")
	if url == "" {
		t.Skip("requires isolated icaan_test database")
	}
	cfg, e := pgx.ParseConfig(url)
	if e != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	ctx := context.Background()
	admin, e := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if e != nil {
		t.Fatal(e)
	}
	defer admin.Close(ctx)
	store, e := New(ctx, url)
	if e != nil {
		t.Fatal(e)
	}
	defer store.Pool.Close()
	org, other, venue, private, device, pending := testID(), testID(), testID(), testID(), testID(), testID()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, e := admin.Exec(ctx, q, args...); e != nil {
			t.Fatal(e)
		}
	}
	exec("INSERT INTO app.organizations VALUES($1,'Test'),($2,'Other')", org, other)
	exec("INSERT INTO app.venues(id,org_id,name,location,status) VALUES($1,$2,'Public test',ST_SetSRID(ST_MakePoint(179,10),4326),'public'),($3,$4,'Private test',ST_SetSRID(ST_MakePoint(-179,10),4326),'private')", venue, org, private, other)
	exec("INSERT INTO app.devices(id,org_id,key_hash,auto_publish) VALUES($1::uuid,$2,$1::text,true),($3::uuid,$4,$3::text,false)", device, org, pending, other)
	exec("INSERT INTO app.assignments VALUES($1,$2,tstzrange(now()-interval '90 days',NULL)),($3,$4,tstzrange(now()-interval '90 days',NULL))", device, venue, pending, private)
	now := time.Now().UTC().Truncate(time.Second)
	batch := Batch{DeviceID: device, Events: []Event{{ID: testID(), ObservedAt: now, CO2: 700, Source: "integration-test", SchemaVersion: 1}}}
	p := Principal{DeviceID: device, OrgID: org}
	first, e := store.Ingest(ctx, p, batch)
	if e != nil || first.Accepted != 1 {
		t.Fatalf("first: %+v %v", first, e)
	}
	duplicate, e := store.Ingest(ctx, p, batch)
	if e != nil || duplicate.Duplicates != 1 {
		t.Fatalf("duplicate: %+v %v", duplicate, e)
	}
	near := batch.Events[0]
	near.ID = testID()
	near.ObservedAt = now.Add(-59 * time.Second)
	if got, err := store.Ingest(ctx, p, Batch{DeviceID: device, Events: []Event{near}}); err != nil || got.Skipped != 1 || got.Accepted != 0 {
		t.Fatalf("frequency: %+v %v", got, err)
	}
	late := batch.Events[0]
	late.ID = testID()
	late.ObservedAt = now.Add(-120 * time.Second)
	middle := late
	middle.ID = testID()
	middle.ObservedAt = now.Add(-61 * time.Second)
	mixed := Batch{DeviceID: device, Events: []Event{middle, late, batch.Events[0]}}
	if got, err := store.Ingest(ctx, p, mixed); err != nil || got.Accepted != 1 || got.Skipped != 1 || got.Duplicates != 1 {
		t.Fatalf("mixed: %+v %v", got, err)
	}
	if got, err := store.Ingest(ctx, p, mixed); err != nil || got.Accepted != 0 || got.Skipped != 1 || got.Duplicates != 2 {
		t.Fatalf("retry: %+v %v", got, err)
	}
	batch.Events[0].CO2 = 800
	if _, e = store.Ingest(ctx, p, batch); e != ErrConflict {
		t.Fatalf("expected conflict: %v", e)
	}
	batch.Events[0].ID = testID()
	batch.Events[0].ObservedAt = now.Add(-time.Minute)
	if got, err := store.Ingest(ctx, p, batch); err != nil || got.Accepted != 1 {
		t.Fatalf("60 seconds: %+v %v", got, err)
	}
	latest, e := store.Detail(ctx, venue)
	if e != nil || (latest.CO2 == nil || *latest.CO2 != 700) {
		t.Fatalf("late event replaced latest: %+v %v", latest, e)
	}
	tx, _ := store.Pool.Begin(ctx)
	defer tx.Rollback(ctx)
	tx.Exec(ctx, "SELECT set_config('app.org_id',$1,true)", other)
	var count int
	if e = tx.QueryRow(ctx, "SELECT count(*) FROM app.measurements WHERE device_id=$1", device).Scan(&count); e != nil || count != 0 {
		t.Fatalf("RLS leak %d %v", count, e)
	}
	tx.Rollback(ctx)
	snap, e := store.Snapshot(ctx, Bounds{170, -20, -170, 20})
	if e != nil {
		t.Fatal(e)
	}
	found := false
	for _, v := range snap.Points {
		if v.ID == private {
			t.Fatal("private leak")
		}
		if v.ID == venue {
			found = true
		}
	}
	if !found {
		t.Fatal("antimeridian misses point")
	}
	if latest.Revision != first.Revision {
		t.Fatal("history update replaced report target")
	}
	scope := Snapshot{Points: []Point{latest.Point}, Revision: snap.Revision}
	updates, resync := store.LiveDelta(ctx, duplicate.Revision, scope)
	if resync || len(updates) != 1 || updates[0].ID != venue || *updates[0].CO2 != 700 {
		t.Fatalf("late observation missing from delta: %+v, %t", updates, resync)
	}
	updates, resync = store.LiveDelta(ctx, duplicate.Revision, Snapshot{Revision: snap.Revision})
	if resync || len(updates) != 0 {
		t.Fatal("out-of-scope venue leaked")
	}
	updates, resync = store.LiveDelta(ctx, first.Revision, Snapshot{Points: scope.Points, Revision: duplicate.Revision})
	if resync || len(updates) != 0 {
		t.Fatal("retry invalidated unchanged chart")
	}
	tile, e := store.Tile(ctx, 0, 0, 0)
	if e != nil || len(tile) == 0 {
		t.Fatalf("tile %v", e)
	}
	history, e := store.History(ctx, venue, now.Add(-time.Hour), now.Add(time.Second))
	if e != nil || len(history) == 0 {
		t.Fatalf("history %v", e)
	}
	// A later device assignment must not relabel prior records.
	moved := testID()
	exec("INSERT INTO app.venues(id,org_id,name,location,status) VALUES($1,$2,'Moved',ST_SetSRID(ST_MakePoint(178,10),4326),'public')", moved, org)
	exec("UPDATE app.assignments SET valid_during=tstzrange(lower(valid_during),$2) WHERE device_id=$1", device, now.Add(time.Second))
	exec("INSERT INTO app.assignments VALUES($1,$2,tstzrange($3,NULL))", device, moved, now.Add(time.Second))
	batch.Events[0].ID = testID()
	batch.Events[0].ObservedAt = now.Add(time.Minute)
	if got, err := store.Ingest(ctx, p, batch); err != nil || got.Accepted != 1 {
		t.Fatalf("moved assignment: %+v %v", got, err)
	}
	old, _ := store.Detail(ctx, venue)
	if old.CO2 == nil || *old.CO2 != 700 {
		t.Fatal("device move relabelled previous measurement")
	}
	exec("UPDATE app.devices SET revoked=true WHERE id=$1", device)
	if _, e = store.Ingest(ctx, p, batch); e != ErrForbidden {
		t.Fatalf("revoked accepted: %v", e)
	}
	exec("UPDATE app.venues SET status='private' WHERE id=$1", venue)
	if _, e = store.Detail(ctx, venue); !NotFound(e) {
		t.Fatal("withdrawn venue visible")
	}
	watermark, err := store.Revision(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, resync := store.LiveDelta(ctx, first.Revision, Snapshot{Revision: watermark}); !resync {
		t.Fatal("withdrawal lacks invalidation")
	}
	var super bool
	store.Pool.QueryRow(ctx, "SELECT rolsuper FROM pg_roles WHERE rolname=current_user").Scan(&super)
	if super {
		t.Fatal("runtime superuser")
	}
}
