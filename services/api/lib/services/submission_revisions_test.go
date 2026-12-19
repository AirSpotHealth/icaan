package services

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestSubmissionCorrectionsOwnershipConcurrencyAndReview(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated database required")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || cfg.Database != "icaan_test" {
		t.Fatal("test database required")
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
	owner, other, reviewer := testID(), testID(), testID()
	var venue string
	defer func() {
		admin.Exec(ctx, "DELETE FROM app.submissions WHERE subject=$1 OR subject=$2", owner, other)
		admin.Exec(ctx, "DELETE FROM app.reviewers WHERE subject=$1", reviewer)
		if venue != "" {
			admin.Exec(ctx, "DELETE FROM app.latest WHERE venue_id=$1", venue)
			admin.Exec(ctx, "DELETE FROM app.devices WHERE id IN(SELECT device_id FROM app.measurements WHERE venue_id=$1)", venue)
			admin.Exec(ctx, "DELETE FROM app.measurements WHERE venue_id=$1", venue)
			admin.Exec(ctx, "DELETE FROM app.venues WHERE id=$1", venue)
		}
	}()
	if _, err = admin.Exec(ctx, "INSERT INTO app.reviewers VALUES($1)", reviewer); err != nil {
		t.Fatal(err)
	}
	zero := 0.0
	parent := Submission{ID: testID(), Name: "Isolated correction fixture", Latitude: -33.88, Longitude: 151.2, CO2: func(v float64) *float64 { return &v }(840), Temperature: &zero, Humidity: &zero, PM25: &zero, ObservedAt: time.Now().UTC().Add(-time.Hour).Truncate(time.Microsecond), Instrument: "Test sensor", Notes: "Test only"}
	if _, err = store.Submissions(ctx, owner, &parent); err != nil {
		t.Fatal(err)
	}
	child := parent
	child.ID = testID()
	child.RevisesID = &parent.ID
	v810 := 810.0
	child.CO2 = &v810
	if _, err = store.Submissions(ctx, owner, &child); err != ErrInvalidRevision {
		t.Fatal("pending parent accepted", err)
	}
	decision := ReviewDecision{Subject: owner, ID: parent.ID, Decision: "rejected", Note: "Check the CO2 value"}
	if _, err = store.Review(ctx, reviewer, &decision); err != nil {
		t.Fatal(err)
	}
	if _, err = store.Submissions(ctx, other, &child); err != ErrInvalidRevision {
		t.Fatal("cross-account correction accepted", err)
	}
	// The same ID in another account must not inherit the first owner's rejection.
	if _, err = store.Submissions(ctx, other, &parent); err != nil {
		t.Fatal(err)
	}
	if _, err = store.Submissions(ctx, other, &child); err != ErrInvalidRevision {
		t.Fatal("ID collision bypassed owner/status check", err)
	}
	saved, err := store.Submissions(ctx, owner, &child)
	if err != nil || len(saved) != 1 || saved[0].Status != "pending" || saved[0].RevisesID == nil || *saved[0].RevisesID != parent.ID {
		t.Fatal("correction save", err)
	}
	if !saved[0].ObservedAt.Equal(parent.ObservedAt) || saved[0].Humidity == nil || *saved[0].Humidity != 0 || saved[0].Temperature == nil || *saved[0].Temperature != 0 || saved[0].PM25 == nil || *saved[0].PM25 != 0 {
		t.Fatal("correction lost time/zero metrics")
	}
	if _, err = store.Submissions(ctx, owner, &child); err != nil {
		t.Fatal("idempotent retry", err)
	}
	changed := child
	v999 := 999.0
	changed.CO2 = &v999
	if _, err = store.Submissions(ctx, owner, &changed); err != ErrConflict {
		t.Fatal("changed retry", err)
	}
	duplicate := child
	duplicate.ID = testID()
	if _, err = store.Submissions(ctx, owner, &duplicate); err != ErrAlreadyRevised {
		t.Fatal("second correction", err)
	}
	original, _, err := store.SubmissionPage(ctx, owner, "", 100)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, row := range original {
		if row.ID == parent.ID {
			found = true
			if row.Status != "rejected" || row.ReviewNote != decision.Note || (row.CO2 == nil || *row.CO2 != 840) || row.RevisedByID == nil || *row.RevisedByID != child.ID {
				t.Fatal("original overwritten or missing revision")
			}
		}
	}
	if !found {
		t.Fatal("original disappeared")
	}
	// Independent reviewers see the prior feedback; contributors cannot read the queue.
	if _, _, err = store.ReviewPage(ctx, owner, "", 100); err != ErrForbidden {
		t.Fatal("contributor read review queue", err)
	}
	found = false
	cursor := ""
	for {
		queue, next, e := store.ReviewPage(ctx, reviewer, cursor, 100)
		if e != nil {
			t.Fatal(e)
		}
		for _, row := range queue {
			if row.ID == child.ID {
				found = true
				if row.PriorReviewNote != decision.Note || row.RevisesID == nil || *row.RevisesID != parent.ID {
					t.Fatal("review context missing")
				}
			}
		}
		if next == "" {
			break
		}
		cursor = next
	}
	if !found {
		t.Fatal("correction absent from queue")
	}
	var count int
	if err = admin.QueryRow(ctx, "SELECT count(*) FROM app.measurements WHERE event_id=$1 OR event_id=$2", parent.ID, child.ID).Scan(&count); err != nil || count != 0 {
		t.Fatal("unreviewed correction published", err)
	}
	decision.ID = child.ID
	decision.Decision = "published"
	decision.Note = "Checked correction"
	result, err := store.Review(ctx, reviewer, &decision)
	if err != nil {
		t.Fatal(err)
	}
	var published struct {
		VenueID string `json:"venueId"`
	}
	if err = json.Unmarshal(result, &published); err != nil {
		t.Fatal(err)
	}
	venue = published.VenueID
	detail, err := store.Detail(ctx, venue)
	if err != nil || (detail.CO2 == nil || *detail.CO2 != 810) {
		t.Fatal("approved correction absent", err)
	}
	if _, err = store.Submissions(ctx, owner, &child); err != nil {
		t.Fatal("retry after publication", err)
	}
	invalid := child
	invalid.ID = testID()
	invalid.RevisesID = &child.ID
	if _, err = store.Submissions(ctx, owner, &invalid); err != ErrInvalidRevision {
		t.Fatal("published parent accepted", err)
	}
	// Concurrent requests for two different correction IDs produce exactly one child.
	another := parent
	another.ID = testID()
	another.VenueID = &venue
	if _, err = store.Submissions(ctx, owner, &another); err != nil {
		t.Fatal(err)
	}
	decision.ID = another.ID
	decision.Decision = "rejected"
	decision.Note = "Check this value"
	if _, err = store.Review(ctx, reviewer, &decision); err != nil {
		t.Fatal(err)
	}
	a, b := another, another
	a.ID = testID()
	b.ID = testID()
	a.RevisesID = &another.ID
	b.RevisesID = &another.ID
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for _, input := range []Submission{a, b} {
		wg.Add(1)
		go func(input Submission) {
			defer wg.Done()
			_, err := store.Submissions(ctx, owner, &input)
			results <- err
		}(input)
	}
	wg.Wait()
	close(results)
	success, conflict := 0, 0
	for e := range results {
		if e == nil {
			success++
		} else if e == ErrAlreadyRevised {
			conflict++
		} else {
			t.Fatal(e)
		}
	}
	if success != 1 || conflict != 1 {
		t.Fatal("concurrent corrections", success, conflict)
	}
	if err = admin.QueryRow(ctx, "SELECT count(*) FROM app.submissions WHERE subject=$1 AND revises_id=$2 AND existing_venue=$3", owner, another.ID, venue).Scan(&count); err != nil || count != 1 {
		t.Fatal("selected venue lost or duplicate", err)
	}
	// A caller with runtime DB privileges cannot bypass the HTTP/service checks.
	insert := `INSERT INTO app.submissions(id,subject,name,address,latitude,longitude,co2,observed_at,instrument,revises_id) VALUES($1,$2,'Isolated direct correction','',0,0,800,now(),'',$3)`
	for _, c := range []struct{ subject, parent, code string }{{other, parent.ID, "23514"}, {owner, child.ID, "23514"}, {owner, parent.ID, "23505"}} {
		tx, e := store.Pool.Begin(ctx)
		if e != nil {
			t.Fatal(e)
		}
		_, e = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", c.subject)
		if e != nil {
			t.Fatal(e)
		}
		_, e = tx.Exec(ctx, insert, testID(), c.subject, c.parent)
		tx.Rollback(ctx)
		var pg *pgconn.PgError
		if !errors.As(e, &pg) || pg.Code != c.code {
			t.Fatalf("database guard expected %s, got %v", c.code, e)
		}
	}
}
