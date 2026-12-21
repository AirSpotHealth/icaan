package httpapi

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/jackc/pgx/v5"
	"icaan/api/lib/services"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func newID() string {
	b := make([]byte, 16)
	rand.Read(b)
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
func TestHTTPUploadToLiveAndRestart(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated DB required")
	}
	cfg, _ := pgx.ParseConfig(dsn)
	if cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	db, e := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close(ctx)
	store, e := services.New(ctx, dsn)
	if e != nil {
		t.Fatal(e)
	}
	defer store.Pool.Close()
	org, venue, device := newID(), newID(), newID()
	token := newID() + newID()
	hash := sha256.Sum256([]byte(token))
	exec := func(q string, args ...any) {
		t.Helper()
		if _, e := db.Exec(ctx, q, args...); e != nil {
			t.Fatal(e)
		}
	}
	exec("INSERT INTO app.organizations VALUES($1,'HTTP integration test')", org)
	exec("INSERT INTO app.venues(id,org_id,name,location,status) VALUES($1,$2,'HTTP venue',ST_SetSRID(ST_MakePoint(12,51),4326),'public')", venue, org)
	exec("INSERT INTO app.devices(id,org_id,key_hash,auto_publish) VALUES($1,$2,$3,true)", device, org, hex.EncodeToString(hash[:]))
	exec("INSERT INTO app.assignments VALUES($1,$2,tstzrange(now()-interval '1 day',NULL))", device, venue)
	api := New(store, Config{Origin: "http://localhost:3000"})
	watchCtx, stopWatch := context.WithCancel(ctx)
	defer stopWatch()
	go api.Watch(watchCtx)
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	wsURL := strings.Replace(server.URL, "http:", "ws:", 1) + "/api/v1/live?west=10&south=50&east=14&north=53"
	liveCtx, stop := context.WithTimeout(ctx, 15*time.Second)
	defer stop()
	c, _, e := websocket.Dial(liveCtx, wsURL, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{"http://localhost:3000"}}})
	if e != nil {
		t.Fatal(e)
	}
	defer c.CloseNow()
	var message struct {
		Type     string           `json:"type"`
		Revision int64            `json:"revision"`
		Points   []services.Point `json:"points"`
	}
	if e = wsjson.Read(liveCtx, c, &message); e != nil || message.Type != "snapshot" {
		t.Fatalf("snapshot: %v", e)
	}
	metricConnection, _, metricErr := websocket.Dial(liveCtx, wsURL+"&metric=humidity", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{"http://localhost:3000"}}})
	if metricErr != nil {
		t.Fatal(metricErr)
	}
	defer metricConnection.CloseNow()
	var metricMessage struct {
		Type   string           `json:"type"`
		Resync bool             `json:"resync"`
		Points []services.Point `json:"points"`
	}
	if metricErr = wsjson.Read(liveCtx, metricConnection, &metricMessage); metricErr != nil || metricMessage.Type != "snapshot" || !metricMessage.Resync {
		t.Fatal("metric initial resync", metricErr)
	}
	zero := 0.0
	body, _ := json.Marshal(services.Batch{DeviceID: device, Events: []services.Event{{ID: newID(), ObservedAt: time.Now().UTC(), CO2: 0, Temperature: &zero, Humidity: &zero, PM25: &zero, Source: "integration-test", SchemaVersion: 1, QualityFlags: []string{}}}})
	for _, field := range []string{"co2", "qualityFlags"} {
		for _, null := range []bool{false, true} {
			var invalid map[string]any
			if err := json.Unmarshal(body, &invalid); err != nil {
				t.Fatal(err)
			}
			event := invalid["events"].([]any)[0].(map[string]any)
			delete(event, field)
			if null {
				event[field] = nil
			}
			raw, _ := json.Marshal(invalid)
			request, _ := http.NewRequest("POST", server.URL+"/api/v1/measurements/batches", bytes.NewReader(raw))
			request.Header.Set("Authorization", "Device "+token)
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if response.StatusCode != 400 {
				t.Fatalf("missing/null %s accepted: %d", field, response.StatusCode)
			}
		}
	}
	var before int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM app.measurements WHERE org_id=$1", org).Scan(&before); err != nil || before != 0 {
		t.Fatalf("invalid input wrote a measurement: %d, %v", before, err)
	}
	request, _ := http.NewRequest("POST", server.URL+"/api/v1/measurements/batches", bytes.NewReader(body))
	request.Header.Set("Authorization", "Device "+token)
	request.Header.Set("Content-Type", "application/json")
	start := time.Now()
	response, e := http.DefaultClient.Do(request)
	if e != nil {
		t.Fatal(e)
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		t.Fatalf("ingest status %d", response.StatusCode)
	}
	found := false
	for !found {
		if e = wsjson.Read(liveCtx, c, &message); e != nil {
			t.Fatal(e)
		}
		for _, p := range message.Points {
			if p.ID == venue && p.CO2 != nil && *p.CO2 == 0 {
				found = true
			}
		}
	}
	if time.Since(start) > 5*time.Second {
		t.Fatal("live update missed 5-second target")
	}
	t.Logf("upload to live update: %s", time.Since(start))
	metricFound := false
	for !metricFound {
		if metricErr = wsjson.Read(liveCtx, metricConnection, &metricMessage); metricErr != nil {
			t.Fatal(metricErr)
		}
		for _, point := range metricMessage.Points {
			if point.ID == venue {
				if point.Value == nil || *point.Value != 0 || !metricMessage.Resync {
					t.Fatal("selected live value/resync lost", metricMessage)
				}
				metricFound = true
			}
		}
	}
	metricConnection.CloseNow()
	committedRevision := message.Revision
	closed := make(chan error, 1)
	go func() {
		for {
			if _, _, err := c.Read(liveCtx); err != nil {
				closed <- err
				return
			}
		}
	}()
	drain, cancelDrain := context.WithTimeout(ctx, 2*time.Second)
	defer cancelDrain()
	if err := api.StopStreams(drain); err != nil {
		t.Fatalf("drain actual live handler: %v", err)
	}
	if code := websocket.CloseStatus(<-closed); code != websocket.StatusGoingAway {
		t.Fatalf("restart close status: %v", code)
	}
	stopWatch()
	server.Close()
	// Restart API/hub against committed state; reconnect receives a fresh watermark.
	other := New(store, Config{Origin: "http://localhost:3000"})
	go other.Watch(ctx)
	restarted := httptest.NewServer(other.Handler())
	defer restarted.Close()
	response, e = http.Get(restarted.URL + "/api/v1/venues/" + venue)
	if e != nil || response.StatusCode != 200 {
		t.Fatal("restart lost committed record")
	}
	var detail services.VenueDetail
	if err := json.NewDecoder(response.Body).Decode(&detail); err != nil || detail.CO2 == nil || *detail.CO2 != 0 || detail.Temperature == nil || *detail.Temperature != 0 || detail.Humidity == nil || *detail.Humidity != 0 || detail.PM25 == nil || *detail.PM25 != 0 {
		t.Fatalf("explicit zero values lost after restart: %v", err)
	}
	response.Body.Close()
	historyURL := restarted.URL + "/api/v1/venues/" + venue + "/history?from=" + detail.ObservedAt.Add(-time.Hour).UTC().Format(time.RFC3339) + "&to=" + detail.ObservedAt.Add(time.Hour).UTC().Format(time.RFC3339)
	longURL := restarted.URL + "/api/v1/venues/" + venue + "/history?from=" + detail.ObservedAt.Add(-32*24*time.Hour).UTC().Format(time.RFC3339) + "&to=" + detail.ObservedAt.Add(time.Hour).UTC().Format(time.RFC3339)
	firstPage, err := http.Get(longURL)
	if err != nil {
		t.Fatal(err)
	}
	firstPage.Body.Close()
	if firstPage.StatusCode != 200 || firstPage.Header.Get("X-Next-Cursor") != detail.ObservedAt.UTC().Truncate(time.Hour).Add(-24*time.Hour).Format(time.RFC3339) {
		t.Fatal("invalid UTC history page", firstPage.StatusCode, firstPage.Header.Get("X-Next-Cursor"))
	}
	historyResponse, historyError := http.Get(historyURL)
	if historyError != nil {
		t.Fatal(historyError)
	}
	var history []services.HistoryPoint
	historyError = json.NewDecoder(historyResponse.Body).Decode(&history)
	historyResponse.Body.Close()
	if historyError != nil || historyResponse.StatusCode != 200 || len(history) != 1 {
		t.Fatalf("history after restart: %v %+v", historyError, history)
	}
	h := history[0]
	if h.Count != 1 || h.Temperature == nil || *h.Temperature != 0 || h.TemperatureCount != 1 || h.Humidity == nil || *h.Humidity != 0 || h.HumidityCount != 1 || h.PM25 == nil || *h.PM25 != 0 || h.PM25Count != 1 {
		t.Fatalf("history lost metric values/counts: %+v", h)
	}
	reconnected, _, err := websocket.Dial(liveCtx, strings.Replace(restarted.URL, "http:", "ws:", 1)+"/api/v1/live?west=10&south=50&east=14&north=53", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{"http://localhost:3000"}}})
	if err != nil {
		t.Fatal(err)
	}
	defer reconnected.CloseNow()
	if err = wsjson.Read(liveCtx, reconnected, &message); err != nil || message.Type != "snapshot" || message.Revision < committedRevision {
		t.Fatalf("reconnect snapshot lost revision: %v", err)
	}
	// The documented socket snapshot is a watermark; public points are loaded
	// through the snapshot/tiles HTTP path rather than resent over the socket.
	response, e = http.Get(restarted.URL + "/api/v1/map/snapshot?west=10&south=50&east=14&north=53")
	if e != nil || response.StatusCode != 200 {
		t.Fatal("reconnect could not resynchronise public points")
	}
	var snapshot services.Snapshot
	err = json.NewDecoder(response.Body).Decode(&snapshot)
	response.Body.Close()
	if err != nil || snapshot.Revision < message.Revision {
		t.Fatalf("public snapshot older than reconnect watermark: %v", err)
	}
	found = false
	for _, p := range snapshot.Points {
		if p.ID == venue && p.CO2 != nil && *p.CO2 == 0 {
			found = true
		}
	}
	if !found {
		t.Fatal("reconnect snapshot lost committed reading")
	}
	request, _ = http.NewRequest("POST", restarted.URL+"/api/v1/measurements/batches", bytes.NewReader(body))
	request.Header.Set("Authorization", "Device "+token)
	response, e = http.DefaultClient.Do(request)
	if e != nil || response.StatusCode != 200 {
		t.Fatal("acknowledged upload could not be retried after restart")
	}
	response.Body.Close()
	var count int
	if err = db.QueryRow(ctx, "SELECT count(*) FROM app.measurements WHERE org_id=$1", org).Scan(&count); err != nil || count != 1 {
		t.Fatalf("retry after restart changed stored count: %d, %v", count, err)
	}
	request, _ = http.NewRequest("POST", restarted.URL+"/api/v1/measurements/batches", bytes.NewReader(body))
	response, e = http.DefaultClient.Do(request)
	if e != nil || response.StatusCode != 401 {
		t.Fatal("unauthenticated upload allowed")
	}
	response.Body.Close()
}
