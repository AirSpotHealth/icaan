package httpapi

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5"
	"icaan/api/lib/services"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

func TestContinuousMinuteReadingsAndQuotas(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("integration only")
	}
	for _, url := range []string{dsn, os.Getenv("ADMIN_TEST_URL")} {
		cfg, err := pgx.ParseConfig(url)
		if err != nil || cfg.Database != "icaan_test" || (cfg.Host != "localhost" && cfg.Host != "127.0.0.1") {
			t.Fatal("local icaan_test required")
		}
	}
	ctx := context.Background()
	db, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(ctx)
	store, err := services.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Pool.Close()
	org, venue, device, token := newID(), newID(), newID(), newID()+newID()
	digest := sha256.Sum256([]byte(token))
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO app.organizations(id,name) VALUES($1,'Isolated minute series')", org)
	exec("INSERT INTO app.venues(id,org_id,name,location,status) VALUES($1,$2,'Isolated continuous test',ST_SetSRID(ST_MakePoint(143,-32),4326),'public')", venue, org)
	exec("INSERT INTO app.devices(id,org_id,key_hash,auto_publish) VALUES($1,$2,$3,true)", device, org, hex.EncodeToString(digest[:]))
	exec("INSERT INTO app.assignments VALUES($1,$2,tstzrange(now()-interval '3 days',NULL))", device, venue)
	srv := New(store, Config{})
	handler := srv.Handler()
	post := func(batch services.Batch, expected int) services.Result {
		t.Helper()
		b, _ := json.Marshal(batch)
		r := httptest.NewRequest("POST", "/api/v1/measurements/batches", bytes.NewReader(b))
		r.Header.Set("Authorization", "Device "+token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != expected || expected == 429 && w.Header().Get("Retry-After") == "" {
			t.Fatalf("expected %d got %d %s", expected, w.Code, w.Body.String())
		}
		var result services.Result
		if expected == 200 && json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatal("receipt")
		}
		return result
	}
	start := time.Now().UTC().Truncate(time.Minute).Add(-24 * time.Hour)
	var events []services.Event
	for i := 0; i < 1440; i++ {
		temp, hum, pm := -1.5, 0.0, float64(i%20)
		events = append(events, services.Event{ID: newID(), ObservedAt: start.Add(time.Duration(i) * time.Minute), CO2: float64(500 + i), Temperature: &temp, Humidity: &hum, PM25: &pm, QualityFlags: []string{}, Source: "isolated", SchemaVersion: 1})
	}
	batch := services.Batch{DeviceID: device, Backfill: true}
	for _, offset := range []int{960, 0, 480} {
		batch.Events = events[offset : offset+480]
		if post(batch, 200).Accepted != 480 || post(batch, 200).Duplicates != 480 {
			t.Fatal("batch accounting")
		}
	}
	var count, latest int
	err = db.QueryRow(ctx, "SELECT (SELECT count(*) FROM app.measurements WHERE venue_id=$1),co2::int FROM app.latest WHERE venue_id=$1", venue).Scan(&count, &latest)
	if err != nil || count != 1440 || latest != 1939 {
		t.Fatal(count, latest, err)
	}
	r := httptest.NewRequest("GET", "/api/v1/venues/"+venue+"/history?from="+start.Format(time.RFC3339)+"&to="+start.Add(24*time.Hour).Format(time.RFC3339), nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	var history []services.HistoryPoint
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &history) != nil {
		t.Fatal(w.Code, w.Body.String())
	}
	var total int64
	for _, h := range history {
		total += h.Count
		if h.TemperatureCount != h.Count || h.HumidityCount != h.Count || h.PM25Count != h.Count || h.Humidity == nil || *h.Humidity != 0 {
			t.Fatal("metric lost", h)
		}
	}
	if total != 1440 {
		t.Fatal("history total", total)
	}
	batch.Events = events[:1]
	for i := 6; i < 120; i++ {
		post(batch, 200)
	}
	post(batch, 429)
	exec("UPDATE app.devices SET revoked=true WHERE id=$1", device)
	post(batch, 401)
}

// A fresh owner and guest bucket keep this independent of existing test data.
func TestDurableCommunityLimitsAndMetricCombinations(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("integration only")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || cfg.Database != "icaan_test" || (cfg.Host != "localhost" && cfg.Host != "127.0.0.1") {
		t.Fatal("local test database required")
	}
	ctx := context.Background()
	store, err := services.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Pool.Close()
	owner, ip := newID(), newID()
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { write(w, 200, map[string]string{"id": owner}) }))
	defer auth.Close()
	conf := Config{AuthURL: auth.URL, AuthKey: "isolated"}
	server := New(store, conf)
	// Use a random test loopback address per run so the durable daily quota cannot leak between runs.
	var suffix [4]byte
	rand.Read(suffix[:])
	remote := fmt.Sprintf("[fd00::%x:%x]:54000", suffix[:2], suffix[2:])
	for _, guest := range []bool{true, false} {
		path := "/api/v1/submissions"
		max := 100
		if guest {
			path += "/guest"
			max = 20
		}
		post := func(input map[string]any, status int) map[string]any {
			t.Helper()
			raw, _ := json.Marshal(input)
			req := httptest.NewRequest("POST", path, bytes.NewReader(raw))
			req.RemoteAddr = remote
			if !guest {
				req.Header.Set("Authorization", "Bearer isolated-participant")
			}
			req.Header.Set("X-Forwarded-For", ip)
			rec := httptest.NewRecorder()
			server.Handler().ServeHTTP(rec, req)
			if rec.Code != status || status == 429 && rec.Header().Get("Retry-After") == "" {
				t.Fatalf("guest=%t got %d want %d: %s", guest, rec.Code, status, rec.Body.String())
			}
			var response map[string]any
			json.Unmarshal(rec.Body.Bytes(), &response)
			return response
		}
		var last map[string]any
		for i := 1; i <= max; i++ {
			data := map[string]any{"id": newID(), "name": "Isolated quota check", "latitude": -33.88, "longitude": 151.2, "address": "", "notes": "", "instrument": "", "observedAt": time.Now().UTC().Format(time.RFC3339Nano)}
			for j, k := range []string{"co2", "temperature", "humidity", "pm25"} {
				if (1+(i-1)%15)&(1<<j) != 0 {
					data[k] = 0
				}
			}
			result := post(data, 200)
			if result["status"] != "pending" {
				t.Fatal("manual mode", result)
			}
			last = data
		}
		server = New(store, Config{AuthURL: auth.URL, AuthKey: "isolated", AutoApproveSubmissions: true})
		if post(last, 200)["status"] != "pending" {
			t.Fatal("retry retroactively published")
		}
		last["id"] = newID()
		post(last, 429)
		server = New(store, conf)
	}
}
