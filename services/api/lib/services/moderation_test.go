package services

import (
	"context"
	"github.com/jackc/pgx/v5"
	"os"
	"testing"
	"time"
)

func TestOwnerApprovalIsolationAndIdempotency(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated test database required")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	ctx := context.Background()
	db, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(ctx)
	store, err := New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Pool.Close()
	org, venue, device, subject := testID(), testID(), testID(), testID()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, e := db.Exec(ctx, q, args...); e != nil {
			t.Fatal(e)
		}
	}
	exec("INSERT INTO app.organizations VALUES($1,'SYNTHETIC moderation')", org)
	exec("INSERT INTO app.identities VALUES($1,$2,'owner')", subject, org)
	exec("INSERT INTO app.venues(id,org_id,name,location,status) VALUES($1,$2,'SYNTHETIC pending',ST_SetSRID(ST_MakePoint(0,0),4326),'public')", venue, org)
	exec("INSERT INTO app.devices(id,org_id,key_hash) VALUES($1,$2,$3)", device, org, testID())
	exec("INSERT INTO app.assignments VALUES($1,$2,tstzrange(now()-interval '1 day',NULL))", device, venue)
	event := Event{ID: testID(), ObservedAt: time.Now().UTC().Truncate(time.Second), CO2: 901, Source: "synthetic-test", SchemaVersion: 1}
	principal := Principal{DeviceID: device, OrgID: org}
	if _, err = store.Ingest(ctx, principal, Batch{DeviceID: device, Events: []Event{event}}); err != nil {
		t.Fatal(err)
	}
	if _, err = store.Detail(ctx, venue); !NotFound(err) {
		t.Fatal("pending reading leaked")
	}
	principal.Subject = testID()
	if _, err = store.Approve(ctx, principal, event.ID, event.ObservedAt); err != ErrForbidden {
		t.Fatalf("unauthorized approval: %v", err)
	}
	principal.Subject = subject
	result, err := store.Approve(ctx, principal, event.ID, event.ObservedAt)
	if err != nil || !result.Changed {
		t.Fatalf("approval: %v %v", result, err)
	}
	point, err := store.Detail(ctx, venue)
	if err != nil || (point.CO2 == nil || *point.CO2 != 901) || point.Revision != result.Revision {
		t.Fatal("approved latest missing")
	}
	again, err := store.Approve(ctx, principal, event.ID, event.ObservedAt)
	if err != nil || again.Changed {
		t.Fatal("approval not idempotent")
	}
	late := event
	late.ID = testID()
	late.ObservedAt = event.ObservedAt.Add(-time.Minute)
	late.CO2 = 630
	pending, err := store.Ingest(ctx, principal, Batch{DeviceID: device, Events: []Event{late}})
	if err != nil {
		t.Fatal(err)
	}
	if items, againSync := store.LiveDelta(ctx, again.Revision, Snapshot{Points: []Point{point.Point}, Revision: pending.Revision}); againSync || len(items) != 0 {
		t.Fatal("pending observation leaked")
	}
	approved, err := store.Approve(ctx, principal, late.ID, late.ObservedAt)
	if err != nil || !approved.Changed {
		t.Fatal(err)
	}
	now, err := store.Detail(ctx, venue)
	if err != nil || now.Revision != point.Revision {
		t.Fatal("late approval changed latest", err)
	}
	if items, againSync := store.LiveDelta(ctx, pending.Revision, Snapshot{Points: []Point{now.Point}, Revision: approved.Revision}); againSync || len(items) != 1 || items[0].ID != venue {
		t.Fatal("missing late approval")
	}
	exec("UPDATE app.venues SET status='private' WHERE id=$1", venue)
	if _, err = store.Detail(ctx, venue); !NotFound(err) {
		t.Fatal("private approved reading leaked")
	}
}
