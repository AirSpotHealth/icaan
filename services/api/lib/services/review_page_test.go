package services

import (
	"context"
	"encoding/base64"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestReviewCursorValidation(t *testing.T) {
	row := ReviewItem{Submission: Submission{ID: testID(), CreatedAt: time.Date(2026, 11, 4, 1, 2, 3, 123456000, time.UTC)}, Subject: testID()}
	raw := reviewNextCursor(row)
	parsed, err := parseReviewCursor(raw)
	if err != nil || !parsed.at.Equal(row.CreatedAt) || parsed.id != row.ID || parsed.subject != row.Subject {
		t.Fatal("cursor lost tie breakers or precision", err)
	}
	for _, value := range []string{"", "!", base64.RawURLEncoding.EncodeToString([]byte("1969-01-01T00:00:00Z|" + row.Subject + "|" + row.ID)), base64.RawURLEncoding.EncodeToString([]byte("2026-11-04T00:00:00Z|not-a-subject|" + row.ID)), base64.RawURLEncoding.EncodeToString([]byte("2026-11-04T00:00:00Z|" + row.ID))} {
		if _, err := parseReviewCursor(value); err != ErrInvalidCursor {
			t.Fatal("accepted invalid cursor", value, err)
		}
	}
}

func TestReviewPagesOrderingDeletionAndRevocation(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated database required")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	adminCfg, err := pgx.ParseConfig(os.Getenv("ADMIN_TEST_URL"))
	if err != nil || adminCfg.Database != "icaan_test" {
		t.Fatal("refusing non-test admin database")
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
	reviewer, owner, other := testID(), testID(), testID()
	defer admin.Exec(ctx, "DELETE FROM app.reviewers WHERE subject=$1", reviewer)
	defer admin.Exec(ctx, "DELETE FROM app.submissions WHERE subject=$1 OR subject=$2", owner, other)
	if _, err = admin.Exec(ctx, "INSERT INTO app.reviewers VALUES($1)", reviewer); err != nil {
		t.Fatal(err)
	}
	stamp := time.Date(2026, 1, 1, 0, 0, 0, 123456000, time.UTC)
	// Both contributors reuse the same IDs and timestamps: all three cursor
	// components are necessary to traverse this valid 210-reading queue.
	insert := `INSERT INTO app.submissions(id,subject,name,address,latitude,longitude,co2,observed_at,instrument,created_at) VALUES($1,$2,'Isolated reviewer pagination fixture','',0,0,820,now(),'',$3)`
	for i := 0; i < 105; i++ {
		id := testID()
		for _, subject := range []string{owner, other} {
			if _, err = admin.Exec(ctx, insert, id, subject, stamp); err != nil {
				t.Fatal(err)
			}
		}
	}
	rows, next, err := store.ReviewPage(ctx, reviewer, "", 25)
	if err != nil || len(rows) != 25 || next == "" {
		t.Fatal("first page", len(rows), err)
	}
	cursor := next
	seen := map[string]bool{}
	var last string
	consume := func(page []ReviewItem) {
		t.Helper()
		for _, row := range page {
			if row.Subject != owner && row.Subject != other {
				continue // Other package tests can have independent pending submissions.
			}
			key := row.Subject + ":" + row.ID
			if seen[key] || key <= last || !row.CreatedAt.Equal(stamp) {
				t.Fatal("duplicate, missing order or timestamp", key, last)
			}
			seen[key] = true
			last = key
		}
	}
	consume(rows)
	// Removing a reviewed cursor anchor must not skip the following record.
	boundary := rows[len(rows)-1]
	if _, err = admin.Exec(ctx, "DELETE FROM app.submissions WHERE subject=$1 AND id=$2", boundary.Subject, boundary.ID); err != nil {
		t.Fatal(err)
	}
	// Other suites can leave more than 20 pages of unrelated pending fixtures.
	visited := map[string]bool{}
	for next != "" {
		if visited[next] {
			t.Fatal("cursor loop")
		}
		visited[next] = true
		rows, next, err = store.ReviewPage(ctx, reviewer, next, 25)
		if err != nil || len(rows) > 25 {
			t.Fatal("later page", err)
		}
		consume(rows)
	}
	if len(seen) != 210 {
		t.Fatal("skipped readings", len(seen))
	}
	for _, subject := range []string{owner, other} {
		for _, position := range []string{"", cursor, reviewNextCursor(ReviewItem{Submission: Submission{ID: testID(), CreatedAt: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)}, Subject: reviewer})} {
			if _, _, err = store.ReviewPage(ctx, subject, position, 25); err != ErrForbidden {
				t.Fatal("cursor granted reviewer access", err)
			}
		}
	}
	if _, err = admin.Exec(ctx, "DELETE FROM app.reviewers WHERE subject=$1", reviewer); err != nil {
		t.Fatal(err)
	}
	if _, _, err = store.ReviewPage(ctx, reviewer, cursor, 25); err != ErrForbidden {
		t.Fatal("revoked reviewer retained access", err)
	}
	for _, limit := range []int{-1, 0, 101} {
		if _, _, err = store.ReviewPage(ctx, reviewer, "", limit); err != ErrInvalidCursor {
			t.Fatal(fmt.Sprintf("accepted limit %d", limit), err)
		}
	}
	if _, _, err = store.ReviewPage(ctx, reviewer, "not-a-cursor!", 25); err != ErrInvalidCursor {
		t.Fatal("invalid cursor", err)
	}
}
