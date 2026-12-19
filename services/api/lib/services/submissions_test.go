package services

import (
	"context"
	"encoding/base64"
	"github.com/jackc/pgx/v5"
	"os"
	"strings"
	"testing"
	"time"
)

func TestSubmissionValidation(t *testing.T) {
	s := Submission{ID: testID(), Name: "Library", Address: "", Instrument: "", CO2: func(v float64) *float64 { return &v }(820), ObservedAt: time.Now()}
	if !s.Valid(time.Now()) {
		t.Fatal("valid rejected")
	}
	for _, test := range []struct {
		field string
		value float64
		valid bool
	}{
		{"temperature", -10, true}, {"temperature", 101, false}, {"humidity", 0, true}, {"humidity", 101, false}, {"pm25", 0, true}, {"pm25", -1, false},
	} {
		candidate := s
		switch test.field {
		case "temperature":
			candidate.Temperature = &test.value
		case "humidity":
			candidate.Humidity = &test.value
		case "pm25":
			candidate.PM25 = &test.value
		}
		if candidate.Valid(time.Now()) != test.valid {
			t.Fatalf("%s=%v validation", test.field, test.value)
		}
	}
	s.Latitude = 91
	if s.Valid(time.Now()) {
		t.Fatal("bad location accepted")
	}
	s.Latitude = 0
	s.Status = "published"
	if s.Valid(time.Now()) {
		t.Fatal("client publication accepted")
	}
}
func TestSubmissionIsolationAndRetries(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated database required")
	}
	cfg, e := pgx.ParseConfig(dsn)
	if e != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	ctx := context.Background()
	s, e := New(ctx, dsn)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Pool.Close()
	owner, other := testID(), testID()
	admin, e := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if e != nil {
		t.Fatal(e)
	}
	defer admin.Close(ctx)
	defer admin.Exec(ctx, "DELETE FROM app.submissions WHERE subject=$1 OR subject=$2", owner, other)
	input := Submission{ID: testID(), Name: "Isolated test place", Address: "", Latitude: 12, Longitude: 13, CO2: func(v float64) *float64 { return &v }(820), ObservedAt: time.Now().UTC().Truncate(time.Second), Instrument: ""}
	temperature, humidity, pm25 := 22.5, 0.0, 7.2
	input.Temperature, input.Humidity, input.PM25 = &temperature, &humidity, &pm25
	rows, e := s.Submissions(ctx, owner, &input)
	if e != nil || len(rows) != 1 || rows[0].Status != "pending" {
		t.Fatalf("save: %v %v", rows, e)
	}
	rows, e = s.Submissions(ctx, owner, &input)
	if e != nil || len(rows) != 1 {
		t.Fatalf("retry: %v", e)
	}
	if rows[0].Temperature == nil || *rows[0].Temperature != temperature || rows[0].Humidity == nil || *rows[0].Humidity != 0 || rows[0].PM25 == nil || *rows[0].PM25 != pm25 {
		t.Fatal("optional metrics lost")
	}
	changed := input
	different := 23.0
	changed.Temperature = &different
	if _, e = s.Submissions(ctx, owner, &changed); e != ErrConflict {
		t.Fatalf("changed optional metric retry: %v", e)
	}
	v900 := 900.0; input.CO2 = &v900
	if _, e = s.Submissions(ctx, owner, &input); e != ErrConflict {
		t.Fatalf("expected conflict: %v", e)
	}
	rows, e = s.Submissions(ctx, other, nil)
	if e != nil || len(rows) != 0 {
		t.Fatal("cross-user disclosure", e)
	}
	var count int
	if e = s.Pool.QueryRow(ctx, "SELECT count(*) FROM app.submissions").Scan(&count); e != nil || count != 0 {
		t.Fatal("unscoped RLS", e)
	}
	rows, e = s.Submissions(ctx, owner, nil)
	if e != nil || len(rows) != 1 || rows[0].CO2 == nil || *rows[0].CO2 != 820 {
		t.Fatal("readback changed", e)
	}
	var publicCount int
	if e = admin.QueryRow(ctx, "SELECT count(*) FROM app.public_latest() WHERE name=$1", input.Name).Scan(&publicCount); e != nil || publicCount != 0 {
		t.Fatal("pending reading leaked to map", e)
	}
}

func TestSubmissionCursorValidation(t *testing.T) {
	for _, raw := range []string{"not-base64!", "eA", "", strings.Repeat("a", 129), base64.RawURLEncoding.EncodeToString([]byte("not-a-date|" + testID()))} {
		if _, err := parseSubmissionCursor(raw); err != ErrInvalidCursor {
			t.Fatalf("invalid cursor accepted: %q", raw)
		}
	}
	row := Submission{ID: testID(), CreatedAt: time.Now().UTC().Truncate(time.Microsecond)}
	cursor, err := parseSubmissionCursor(submissionNextCursor(row))
	if err != nil || cursor.id != row.ID || !cursor.at.Equal(row.CreatedAt) {
		t.Fatal("cursor precision lost", err)
	}
	input := Submission{ID: testID(), Name: "Isolated fixture", CO2: func(v float64) *float64 { return &v }(820), ObservedAt: time.Now(), PublishedVenueID: &row.ID}
	if input.Valid(time.Now()) {
		t.Fatal("client publication reference accepted")
	}
}

func TestSubmissionPagesIsolationAndStableOrdering(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated database required")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	ctx := context.Background()
	store, err := New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Pool.Close()
	admin, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	owner, other := testID(), testID()
	defer admin.Exec(ctx, "DELETE FROM app.submissions WHERE subject=$1 OR subject=$2", owner, other)
	insert := `INSERT INTO app.submissions(id,subject,name,address,latitude,longitude,co2,observed_at,instrument,created_at) SELECT gen_random_uuid(),$1,'Isolated pagination fixture','',0,0,820,now(),'',$2 FROM generate_series(1,$3)`
	stamp := time.Now().UTC().Add(-3 * 24 * time.Hour).Truncate(time.Microsecond)
	if _, err = admin.Exec(ctx, insert, owner, stamp, 205); err != nil {
		t.Fatal(err)
	}
	if _, err = admin.Exec(ctx, insert, other, stamp, 8); err != nil {
		t.Fatal(err)
	}
	rows, next, err := store.SubmissionPage(ctx, owner, "", 25)
	if err != nil || len(rows) != 25 || next == "" {
		t.Fatal("first page", len(rows), err)
	}
	foreignCursor := next
	seen := map[string]bool{}
	for _, row := range rows {
		seen[row.ID] = true
	}
	// A new upload must not shift older-page boundaries; deleting the boundary
	// must not invalidate a cursor, because it is a position rather than a row ID.
	if _, err = admin.Exec(ctx, insert, owner, time.Now(), 1); err != nil {
		t.Fatal(err)
	}
	if _, err = admin.Exec(ctx, "DELETE FROM app.submissions WHERE subject=$1 AND id=$2", owner, rows[len(rows)-1].ID); err != nil {
		t.Fatal(err)
	}
	previous := rows[len(rows)-1].ID
	for pages := 0; next != ""; pages++ {
		if pages > 20 {
			t.Fatal("cursor loop")
		}
		rows, next, err = store.SubmissionPage(ctx, owner, next, 25)
		if err != nil || len(rows) > 25 {
			t.Fatal("older page", err)
		}
		for _, row := range rows {
			if seen[row.ID] || !row.CreatedAt.Equal(stamp) || row.ID >= previous {
				t.Fatal("duplicate, shifted or unordered row")
			}
			seen[row.ID] = true
			previous = row.ID
		}
	}
	if len(seen) != 205 {
		t.Fatalf("skipped original records: %d", len(seen))
	}
	otherRows, _, err := store.SubmissionPage(ctx, other, "", 25)
	if err != nil || len(otherRows) != 8 {
		t.Fatal("other subject", err)
	}
	for _, row := range otherRows {
		if seen[row.ID] {
			t.Fatal("cross-subject leak")
		}
	}
	if _, _, err = store.SubmissionPage(ctx, owner, "invalid!", 25); err != ErrInvalidCursor {
		t.Fatal("invalid cursor accepted", err)
	}
	// A cursor from another account does not change RLS scope.
	more, _, err := store.SubmissionPage(ctx, other, foreignCursor, 25)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range more {
		if seen[row.ID] {
			t.Fatal("cursor bypassed RLS")
		}
	}
}
