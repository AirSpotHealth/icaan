package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/jackc/pgx/v5"
	"icaan/api/lib/services"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

func TestAuthenticatedSubmissionHTTP(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated DB required")
	}
	cfg, e := pgx.ParseConfig(dsn)
	if e != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	ctx := context.Background()
	store, e := services.New(ctx, dsn)
	if e != nil {
		t.Fatal(e)
	}
	defer store.Pool.Close()
	subject := newID()
	admin, e := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if e != nil {
		t.Fatal(e)
	}
	defer admin.Close(ctx)
	defer admin.Exec(ctx, "DELETE FROM app.submissions WHERE subject=$1", subject)
	// Isolated auth transport double. It cannot authenticate against a real provider.
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer isolated-test-token" {
			w.WriteHeader(401)
			return
		}
		write(w, 200, map[string]string{"id": subject})
	}))
	defer auth.Close()
	handler := New(store, Config{AuthURL: auth.URL, AuthKey: "isolated-test-key"}).Handler()
	payload := services.Submission{ID: newID(), Name: "HTTP fixture", Address: "Isolated test", Latitude: 0, Longitude: 0, CO2: func(v float64) *float64 { return &v }(0), ObservedAt: time.Now().UTC().Truncate(time.Second), Instrument: "Fixture"}
	// Input contains only documented writable fields, never read/review metadata.
	wire := map[string]any{"id": payload.ID, "name": payload.Name, "address": payload.Address,
		"latitude": payload.Latitude, "longitude": payload.Longitude, "co2": payload.CO2,
		"observedAt": payload.ObservedAt, "instrument": payload.Instrument, "notes": payload.Notes}
	raw, _ := json.Marshal(wire)
	send := func(method, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1/submissions", bytes.NewReader(raw))
		r.Header.Set("Authorization", token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	if w := send("POST", "Bearer forged"); w.Code != 401 {
		t.Fatal("forged identity accepted", w.Code)
	}
	valid := append([]byte(nil), raw...)
	for _, field := range []string{"latitude", "longitude", "co2", "address", "instrument", "notes"} {
		for _, null := range []bool{false, true} {
			var invalid map[string]any
			if err := json.Unmarshal(valid, &invalid); err != nil {
				t.Fatal(err)
			}
			delete(invalid, field)
			if null {
				invalid[field] = nil
			}
			raw, _ = json.Marshal(invalid)
			if w := send("POST", "Bearer isolated-test-token"); w.Code != 400 {
				t.Fatalf("missing/null %s accepted: %d", field, w.Code)
			}
		}
	}
	var before int
	if err := admin.QueryRow(ctx, "SELECT count(*) FROM app.submissions WHERE subject=$1", subject).Scan(&before); err != nil || before != 0 {
		t.Fatalf("invalid submission wrote data: %d, %v", before, err)
	}
	raw = valid
	if w := send("POST", "Bearer isolated-test-token"); w.Code != 200 {
		t.Fatal("save failed", w.Code, w.Body.String())
	}
	w := send("GET", "Bearer isolated-test-token")
	var rows []services.Submission
	if e = json.Unmarshal(w.Body.Bytes(), &rows); e != nil || w.Code != 200 || len(rows) != 1 || rows[0].Status != "pending" || (rows[0].CO2 == nil || *rows[0].CO2 != 0) || rows[0].Latitude != 0 || rows[0].Longitude != 0 {
		t.Fatal("readback failed", w.Code, e)
	}
	for _, query := range []string{"?limit=0", "?limit=101", "?limit=no", "?cursor=invalid!"} {
		r := httptest.NewRequest("GET", "/api/v1/submissions"+query, nil)
		r.Header.Set("Authorization", "Bearer isolated-test-token")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 400 {
			t.Fatal("invalid page accepted", query, w.Code)
		}
	}
	other := payload
	other.ID = newID()
	if _, e = store.Submissions(ctx, subject, &other); e != nil {
		t.Fatal(e)
	}
	cursor := ""
	for page := 0; page < 2; page++ {
		r := httptest.NewRequest("GET", "/api/v1/submissions?limit=1&cursor="+cursor, nil)
		r.Header.Set("Authorization", "Bearer isolated-test-token")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		var data []services.Submission
		if e = json.Unmarshal(w.Body.Bytes(), &data); e != nil || w.Code != 200 || len(data) != 1 {
			t.Fatal("HTTP pagination", w.Code, e)
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("private page cacheable")
		}
		cursor = w.Header().Get("X-Next-Cursor")
		if (page == 0 && cursor == "") || (page == 1 && cursor != "") {
			t.Fatal("incorrect next cursor", page)
		}
	}
	// Corrections share the authenticated input contract and retain retry identity.
	wire["revisesId"] = payload.ID
	wire["id"] = newID()
	raw, _ = json.Marshal(wire)
	if w := send("POST", "Bearer isolated-test-token"); w.Code != 400 {
		t.Fatal("pending correction", w.Code, w.Body.String())
	}
	if _, e = admin.Exec(ctx, "UPDATE app.submissions SET status='rejected',review_note='Check the measurement' WHERE subject=$1 AND id=$2", subject, payload.ID); e != nil {
		t.Fatal(e)
	}
	for retry := 0; retry < 2; retry++ {
		if w := send("POST", "Bearer isolated-test-token"); w.Code != 200 {
			t.Fatal("correction HTTP retry", w.Code, w.Body.String())
		}
	}
	wire["revisedById"] = newID()
	raw, _ = json.Marshal(wire)
	if w := send("POST", "Bearer isolated-test-token"); w.Code != 400 {
		t.Fatal("client supplied revision result", w.Code)
	}
	delete(wire, "revisedById")
	wire["id"] = newID()
	raw, _ = json.Marshal(wire)
	if w := send("POST", "Bearer isolated-test-token"); w.Code != 409 {
		t.Fatal("duplicate revision HTTP status", w.Code, w.Body.String())
	}
	wire["revisesId"] = newID()
	raw, _ = json.Marshal(wire)
	if w := send("POST", "Bearer isolated-test-token"); w.Code != 400 {
		t.Fatal("missing parent HTTP status", w.Code, w.Body.String())
	}

}
