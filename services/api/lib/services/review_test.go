package services

import (
	"context"
	"encoding/json"
	"github.com/jackc/pgx/v5"
	"os"
	"testing"
	"time"
)

func TestCommunityReviewLifecycle(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated database required")
	}
	cfg, e := pgx.ParseConfig(dsn)
	if e != nil || cfg.Database != "icaan_test" {
		t.Fatal("test database required")
	}
	ctx := context.Background()
	s, e := New(ctx, dsn)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Pool.Close()
	admin, e := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if e != nil {
		t.Fatal(e)
	}
	defer admin.Close(ctx)
	owner, reviewer := testID(), testID()
	var venue string
	defer func() {
		admin.Exec(ctx, "DELETE FROM app.submissions WHERE subject=$1", owner)
		admin.Exec(ctx, "DELETE FROM app.reviewers WHERE subject=$1 OR subject=$2", reviewer, owner)
		if venue != "" {
			admin.Exec(ctx, "DELETE FROM app.latest WHERE venue_id=$1", venue)
			admin.Exec(ctx, "DELETE FROM app.devices WHERE id IN(SELECT device_id FROM app.measurements WHERE venue_id=$1)", venue)
			admin.Exec(ctx, "DELETE FROM app.measurements WHERE venue_id=$1", venue)
			admin.Exec(ctx, "DELETE FROM app.venues WHERE id=$1", venue)
		}
	}()
	temperature, humidity, pm25 := 22.5, 0.0, 0.0
	input := Submission{Temperature: &temperature, Humidity: &humidity, PM25: &pm25, ID: testID(), Name: "Isolated community review fixture", CO2: func(v float64) *float64 { return &v }(840), ObservedAt: time.Now().UTC().Truncate(time.Second)}
	if _, e = s.Submissions(ctx, owner, &input); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Review(ctx, owner, nil); e != ErrForbidden {
		t.Fatal("ordinary user read queue", e)
	}
	decision := ReviewDecision{Subject: owner, ID: input.ID, Decision: "published", Note: "Checked"}
	if _, e = s.Review(ctx, owner, &decision); e != ErrForbidden {
		t.Fatal("ordinary user published", e)
	}
	if _, e = admin.Exec(ctx, "INSERT INTO app.reviewers VALUES($1),($2)", reviewer, owner); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Review(ctx, owner, &decision); e != ErrForbidden {
		t.Fatal("self approval", e)
	}
	queue, e := s.Review(ctx, reviewer, nil)
	if e != nil || len(queue) == 0 {
		t.Fatal("queue", e)
	}
	result, e := s.Review(ctx, reviewer, &decision)
	if e != nil {
		t.Fatal(e)
	}
	var published struct {
		Venue string `json:"venueId"`
	}
	if e = json.Unmarshal(result, &published); e != nil {
		t.Fatal(e)
	}
	venue = published.Venue
	repeated, e := s.Review(ctx, reviewer, &decision)
	if e != nil || string(result) != string(repeated) {
		t.Fatal("retry", e)
	}
	var count int
	if e = admin.QueryRow(ctx, "SELECT count(*) FROM app.public_latest() WHERE id=$1", venue).Scan(&count); e != nil || count != 1 {
		t.Fatal("not public", e)
	}
	if e = admin.QueryRow(ctx, "SELECT count(*) FROM app.outbox WHERE $1::uuid=ANY(venue_ids)", venue).Scan(&count); e != nil || count != 1 {
		t.Fatal("outbox duplicate/missing", e)
	}
	detail, e := s.Detail(ctx, venue)
	if e != nil || detail.Temperature == nil || *detail.Temperature != 22.5 || detail.Humidity == nil || *detail.Humidity != 0 || detail.PM25 == nil || *detail.PM25 != 0 {
		t.Fatal("published optional metrics missing, including valid zero", e)
	}
	rows, e := s.Submissions(ctx, owner, nil)
	if e != nil || rows[0].Status != "published" || rows[0].ReviewNote != "Checked" || rows[0].PublishedVenueID == nil || *rows[0].PublishedVenueID != venue {
		t.Fatal("owner status", e)
	}
	if _, e = s.Submissions(ctx, owner, &input); e != nil {
		t.Fatal("retry after publication", e)
	}
	decision.Decision = "rejected"
	if _, e = s.Review(ctx, reviewer, &decision); e != ErrConflict {
		t.Fatal("terminal decision changed", e)
	}
	input.ID = testID()
	if _, e = s.Submissions(ctx, owner, &input); e != nil {
		t.Fatal(e)
	}
	decision.ID = input.ID
	decision.Note = "Check the observation time"
	if _, e = s.Review(ctx, reviewer, &decision); e != nil {
		t.Fatal(e)
	}
	if e = admin.QueryRow(ctx, "SELECT count(*) FROM app.measurements WHERE event_id=$1", input.ID).Scan(&count); e != nil || count != 0 {
		t.Fatal("declined event published", e)
	}
	// An explicitly selected location keeps one public point and its history.
	linked := input
	linked.ID = testID()
	linked.VenueID = &venue
	v400 := 400.0; linked.CO2 = &v400
	olderTemperature := 31.0
	linked.Temperature = &olderTemperature
	linked.ObservedAt = input.ObservedAt.Add(-time.Hour)
	if _, e = s.Submissions(ctx, owner, &linked); e != nil {
		t.Fatal("linked submission", e)
	}
	decision.ID = linked.ID
	decision.Decision = "published"
	decision.Note = "Checked"
	data, e := s.Review(ctx, reviewer, &decision)
	if e != nil {
		t.Fatal("linked approval", e)
	}
	var linkedResult struct {
		Venue string `json:"venueId"`
	}
	json.Unmarshal(data, &linkedResult)
	if linkedResult.Venue != venue {
		t.Fatal("created duplicate venue")
	}
	var co2 float64
	if e = admin.QueryRow(ctx, "SELECT co2 FROM app.public_latest() WHERE id=$1", venue).Scan(&co2); e != nil || co2 != 840 {
		t.Fatal("old reading replaced latest", e)
	}
	detail, e = s.Detail(ctx, venue)
	if e != nil || detail.Temperature == nil || *detail.Temperature != 22.5 {
		t.Fatal("late approval replaced latest metrics", e)
	}
	linked.ID = testID()
	v915 := 915.0; linked.CO2 = &v915
	linked.Temperature, linked.Humidity, linked.PM25 = nil, nil, nil
	linked.ObservedAt = input.ObservedAt.Add(time.Minute)
	if _, e = s.Submissions(ctx, owner, &linked); e != nil {
		t.Fatal(e)
	}
	detail, e = s.Detail(ctx, venue)
	if e != nil || (detail.CO2 == nil || *detail.CO2 != 840) || detail.Temperature == nil || *detail.Temperature != 22.5 {
		t.Fatal("pending reading changed public detail", e)
	}
	decision.ID = linked.ID
	if _, e = s.Review(ctx, reviewer, &decision); e != nil {
		t.Fatal(e)
	}
	if e = admin.QueryRow(ctx, "SELECT co2 FROM app.public_latest() WHERE id=$1", venue).Scan(&co2); e != nil || co2 != 915 {
		t.Fatal("new latest missing", e)
	}
	detail, e = s.Detail(ctx, venue)
	if e != nil || (detail.CO2 == nil || *detail.CO2 != 915) || detail.Temperature != nil || detail.Humidity != nil || detail.PM25 != nil {
		t.Fatal("old metrics carried forward into newer observation", e)
	}
	rawDetail, e := json.Marshal(detail)
	var fields map[string]any
	if e != nil {
		t.Fatal(e)
	}
	if e = json.Unmarshal(rawDetail, &fields); e != nil {
		t.Fatal(e)
	}
	for _, key := range []string{"temperature", "humidity", "pm25", "subject", "instrument", "notes", "org_id", "device_id"} {
		if _, ok := fields[key]; ok {
			t.Fatal("missing or private value exposed", key)
		}
	}
	if e = admin.QueryRow(ctx, "SELECT count(*) FROM app.measurements WHERE venue_id=$1", venue).Scan(&count); e != nil || count != 3 {
		t.Fatal("history not retained", e)
	}
	linked.ID = testID()
	linked.Latitude = 20
	if _, e = s.Submissions(ctx, owner, &linked); e != ErrInvalidSelection {
		t.Fatal("mismatched coordinates accepted", e)
	}
	linked.Latitude = 0
	if _, e = s.Submissions(ctx, owner, &linked); e != nil {
		t.Fatal(e)
	}
	if _, e = admin.Exec(ctx, "UPDATE app.venues SET status='private' WHERE id=$1", venue); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Detail(ctx, venue); !NotFound(e) {
		t.Fatal("private venue detail exposed", e)
	}
	decision.ID = linked.ID
	if _, e = s.Review(ctx, reviewer, &decision); e != ErrConflict {
		t.Fatal("private venue republished", e)
	}
	linked.ID = testID()
	if _, e = s.Submissions(ctx, owner, &linked); e != ErrInvalidSelection {
		t.Fatal("private location selectable", e)
	}

}
