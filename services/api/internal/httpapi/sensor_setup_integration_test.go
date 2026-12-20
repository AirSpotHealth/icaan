package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"icaan/api/lib/services"
)

func TestSensorOwnerJourney(t *testing.T) {
	ctx := context.Background()
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated database required")
	}
	for _, url := range []string{dsn, os.Getenv("ADMIN_TEST_URL")} {
		c, err := pgx.ParseConfig(url)
		if err != nil || c.Database != "icaan_test" || (c.Host != "localhost" && c.Host != "127.0.0.1") {
			t.Fatal("local test database required")
		}
	}
	admin, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	store, err := services.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Pool.Close()
	owner, reviewer := "Bearer owner", "Bearer reviewer"
	users := map[string]string{owner: newID(), reviewer: newID()}
	if _, err := admin.Exec(ctx, "INSERT INTO app.reviewers(subject) VALUES ($1)", users[reviewer]); err != nil {
		t.Fatal(err)
	}
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sub, ok := users[r.Header.Get("Authorization")]
		if !ok {
			w.WriteHeader(401)
			return
		}
		write(w, 200, map[string]string{"id": sub})
	}))
	defer auth.Close()
	handler := New(store, Config{AuthURL: auth.URL, AuthKey: "isolated"}).Handler()
	type obj = map[string]any
	call := func(token, path string, input any, want int) string {
		t.Helper()
		method := "GET"
		if input != nil {
			method = "POST"
		}
		data, e := json.Marshal(input)
		if e != nil {
			t.Fatal(e)
		}
		r := httptest.NewRequest(method, "/api/v1/"+path, bytes.NewReader(data))
		r.Header.Set("Authorization", token)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d", method, path, w.Code, want)
		}
		return w.Body.String()
	}
	field := func(data, key string) string {
		t.Helper()
		var v obj
		if json.Unmarshal([]byte(data), &v) != nil || v[key] == nil {
			t.Fatal("missing " + key)
		}
		return v[key].(string)
	}
	org := field(call(owner, "organizations", obj{"name": "Isolated " + newID(), "category": "library", "region": "Australia"}, 201), "id")
	devices := "organizations/" + org + "/devices"
	call(owner, devices, obj{"label": "Indoor"}, 403)
	call(reviewer, "review/organizations", obj{"orgId": org, "decision": "approved"}, 200)
	created := call(owner, devices, obj{"label": "Indoor"}, 201)
	device := field(created, "id")
	key := "Device " + field(created, "apiKey")
	assign := devices + "/" + device + "/assignment"
	call(reviewer, assign, nil, 403)
	now := time.Now().UTC().Truncate(time.Second)
	event := func(minutes int) services.Event {
		return services.Event{ID: newID(), ObservedAt: now.Add(time.Duration(minutes) * time.Minute), CO2: 712, Source: "AirGradient", SchemaVersion: 1, QualityFlags: []string{}}
	}
	send := func(e services.Event, status int) string {
		t.Helper()
		return call(key, "measurements/batches", services.Batch{DeviceID: device, Events: []services.Event{e}}, status)
	}
	first := event(-30)
	send(first, 403)
	a := obj{"name": "Room A", "latitude": 0, "longitude": 0, "effectiveAt": now.Add(-time.Hour)}
	call(owner, assign, a, 400)
	a["autoPublish"] = false
	call(reviewer, assign, a, 403)
	other := field(call(owner, "organizations", obj{"name": "Other " + newID()}, 201), "id")
	for _, control := range []struct{ org, status string }{{org, "private"}, {org, "pending"}, {other, "public"}} {
		hidden := newID()
		if _, err = admin.Exec(ctx, "INSERT INTO app.venues(id,org_id,name,location,status) VALUES($1,$2,'Hidden',ST_SetSRID(ST_MakePoint(0,0),4326),$3)", hidden, control.org, control.status); err != nil {
			t.Fatal(err)
		}
		call(owner, assign, obj{"venueId": hidden, "autoPublish": true}, 403)
		if strings.Contains(call(owner, assign, nil, 200), hidden) {
			t.Fatal("ineligible venue in chooser")
		}
	}
	call(owner, assign, obj{"venueId": newID(), "name": "Bad", "autoPublish": true}, 400)
	call(owner, assign, obj{"venueId": newID(), "autoPublish": nil}, 400)
	call(owner, assign, obj{"name": "Bad", "latitude": 86, "longitude": 180, "autoPublish": true}, 400)
	v1 := field(call(owner, assign, a, 200), "venueId")
	call(owner, assign, a, 409)
	if !strings.Contains(call(owner, "organizations", nil, 200), v1) {
		t.Fatal("missing assignment")
	}
	if !strings.Contains(send(first, 200), `"accepted":1`) || !strings.Contains(send(first, 200), `"duplicates":1`) {
		t.Fatal("acknowledgement")
	}
	if !strings.Contains(call(owner, assign, nil, 200), first.ID) {
		t.Fatal("missing review item")
	}
	call("", "venues/"+v1, nil, 404)
	approval := "measurements/" + first.ID + "/approval"
	body := obj{"deviceId": device, "observedAt": first.ObservedAt}
	call(owner, approval, body, 200)
	call("", "venues/"+v1, nil, 200)
	history := "/history?from=" + now.Add(-time.Hour).Format(time.RFC3339) + "&to=" + now.Format(time.RFC3339)
	if !strings.Contains(call("", "venues/"+v1+history, nil, 200), `"count":1`) {
		t.Fatal("history")
	}
	// A v0.1.0 installation may have several closed intervals with no
	// per-venue policy. A new automatic policy must not publish late data from those.
	if _, err = admin.Exec(ctx, "INSERT INTO app.assignments(device_id,venue_id,valid_during) VALUES($1,$2,tstzrange($3,$4))", device, v1, now.Add(-3*time.Hour), now.Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	a["previousVenueId"] = v1
	a["autoPublish"] = true
	a["name"] = "Room B"
	a["effectiveAt"] = now.Add(-40 * time.Minute)
	call(owner, assign, a, 409)
	a["effectiveAt"] = now.Add(time.Hour)
	call(owner, assign, a, 409)
	a["effectiveAt"] = now.Add(-10 * time.Minute)
	v2 := field(call(owner, assign, a, 200), "venueId")
	late := event(-15)
	send(late, 200)
	current := event(-10)
	send(current, 200)
	legacy := event(-120)
	send(legacy, 200)
	pending := call(owner, assign, nil, 200)
	if !strings.Contains(pending, legacy.ID) {
		t.Fatal("legacy assignment acquired the new automatic policy")
	}
	if !strings.Contains(pending, late.ID) || !strings.Contains(pending, `"venueName":"Room A"`) || strings.Contains(pending, current.ID) || strings.Contains(pending, first.ID) {
		t.Fatal("incorrect assignment or review policy", pending)
	}
	call("", "venues/"+v2, nil, 200)
	call(owner, assign, obj{"previousVenueId": v2, "venueId": v1, "autoPublish": false}, 200)
	call(owner, devices+"/"+device+"/revoke", obj{}, 200)
	call(owner, assign, nil, 403)
	send(event(0), 401)
}
