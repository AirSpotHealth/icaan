package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/jackc/pgx/v5"
	"icaan/api/lib/services"
)

// Opt-in: real HTTP, WebSockets, runtime RLS role and PostgreSQL, isolated fixtures.
func TestMixedLoad(t *testing.T) {
	if os.Getenv("ICAAN_LOAD_TEST") != "1" {
		t.Skip("set ICAAN_LOAD_TEST=1 with isolated integration database")
	}
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	minutes := 1
	if value := os.Getenv("ICAAN_LOAD_MINUTES"); value != "" {
		minutes, err = strconv.Atoi(value)
		if err != nil || minutes < 1 || minutes > 60 {
			t.Fatal("ICAAN_LOAD_MINUTES must be between 1 and 60")
		}
	}
	adminConfig, adminErr := pgx.ParseConfig(os.Getenv("ADMIN_TEST_URL"))
	local := func(host string) bool { return host == "localhost" || host == "127.0.0.1" || host == "::1" }
	if adminErr != nil || adminConfig.Database != "icaan_test" || !local(adminConfig.Host) || !local(cfg.Host) {
		t.Fatal("load tests require local icaan_test connections for both database roles")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(minutes)*time.Minute+2*time.Minute)
	defer cancel()
	db, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(context.Background())
	store, err := services.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Pool.Close()
	const devices = 1000
	const viewers = 100
	expectedEvents := devices * (minutes + 1)
	clock := time.Now()
	org := newID()
	defer func() {
		cleanup, stop := context.WithTimeout(context.Background(), 30*time.Second)
		defer stop()
		tx, e := db.Begin(cleanup)
		if e != nil {
			t.Error(e)
			return
		}
		defer tx.Rollback(cleanup)
		for _, q := range []string{
			"DELETE FROM app.outbox WHERE venue_ids && ARRAY(SELECT id FROM app.venues WHERE org_id=$1)",
			"DELETE FROM app.hourly WHERE venue_id IN(SELECT id FROM app.venues WHERE org_id=$1)",
			"DELETE FROM app.daily WHERE venue_id IN(SELECT id FROM app.venues WHERE org_id=$1)",
			"DELETE FROM app.measurements WHERE org_id=$1", "DELETE FROM app.event_keys WHERE org_id=$1", "DELETE FROM app.latest WHERE org_id=$1",
			"DELETE FROM app.assignments WHERE device_id IN(SELECT id FROM app.devices WHERE org_id=$1)",
			"DELETE FROM app.devices WHERE org_id=$1", "DELETE FROM app.venues WHERE org_id=$1", "DELETE FROM app.organizations WHERE id=$1",
		} {
			if _, e = tx.Exec(cleanup, q, org); e != nil {
				t.Error(e)
				return
			}
		}
		if e = tx.Commit(cleanup); e != nil {
			t.Error(e)
		}
	}()

	ids := make([]string, devices)
	venues := make([]string, devices)
	tokens := make([]string, devices)
	batch := &pgx.Batch{}
	batch.Queue("INSERT INTO app.organizations VALUES($1,'SYNTHETIC isolated performance test')", org)
	for i := range ids {
		ids[i] = newID()
		venues[i] = newID()
		tokens[i] = newID() + newID()
		hash := sha256.Sum256([]byte(tokens[i]))
		batch.Queue("INSERT INTO app.venues(id,org_id,name,location,status) VALUES($1,$2,$3,ST_SetSRID(ST_MakePoint($4,$5),4326),'public')", venues[i], org, fmt.Sprintf("SYNTHETIC load %d", i), 12.0+float64(i%100)/1000, 51.0+float64(i/100)/1000)
		batch.Queue("INSERT INTO app.devices(id,org_id,key_hash,auto_publish) VALUES($1,$2,$3,true)", ids[i], org, hex.EncodeToString(hash[:]))
		batch.Queue("INSERT INTO app.assignments VALUES($1,$2,tstzrange(now()-interval '1 day',NULL))", ids[i], venues[i])
	}
	if err = db.SendBatch(ctx, batch).Close(); err != nil {
		t.Fatal(err)
	}
	api := New(store, Config{TrustProxy: true, Origin: "http://localhost:3000"})
	go api.Watch(ctx)
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	client := &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{MaxIdleConns: 200, MaxIdleConnsPerHost: 200}}
	defer client.CloseIdleConnections()
	wsURL := strings.Replace(server.URL, "http:", "ws:", 1) + "/api/v1/live?west=11.99&south=50.99&east=12.11&north=51.02"
	type liveMessage struct {
		Revision int64            `json:"revision"`
		Points   []services.Point `json:"points"`
	}
	var mu sync.Mutex
	// Fixed-size monotonic timestamps bound generator memory even for an hour.
	// Each venue/cycle has one unique CO2 value; snapshots cannot count as a new delivery.
	seen := make([][]int64, viewers)
	ack := make([]int64, expectedEvents)
	venueIndex := make(map[string]int, devices)
	for i, venue := range venues {
		venueIndex[venue] = i
	}
	var uploadMs, detailMs, chartMs, tileMs []float64
	var busy, failures, streamFailures atomic.Int64
	sockets := make([]*websocket.Conn, 0, viewers)
	for i := 0; i < viewers; i++ {
		c, _, e := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{"http://localhost:3000"}}})
		if e != nil {
			t.Fatal(e)
		}
		c.SetReadLimit(1 << 20)
		sockets = append(sockets, c)
		seen[i] = make([]int64, expectedEvents)
		var initial liveMessage
		if e = wsjson.Read(ctx, c, &initial); e != nil {
			t.Fatal(e)
		}
		go func(index int, c *websocket.Conn) {
			for {
				var msg liveMessage
				if e := wsjson.Read(ctx, c, &msg); e != nil {
					if ctx.Err() == nil {
						streamFailures.Add(1)
						if index == 0 {
							t.Logf("live read failed: %v", e)
						}
					}
					return
				}
				now := time.Since(clock).Nanoseconds()
				mu.Lock()
				for _, p := range msg.Points {
					device, ok := venueIndex[p.ID]
					if !ok {
						continue
					}
					if p.CO2 == nil {
						continue
					}
					cycle := int(*p.CO2) - 799
					if *p.CO2 == 700 {
						cycle = 0
					}
					if cycle < 0 || cycle > minutes || *p.CO2 != float64(int(*p.CO2)) {
						continue
					}
					key := cycle*devices + device
					if seen[index][key] == 0 {
						seen[index][key] = now
					}
				}
				mu.Unlock()
			}
		}(i, c)
	}
	defer func() {
		cancel()
		for _, c := range sockets {
			c.CloseNow()
		}
	}()
	var requestID atomic.Int64
	type resourceSample struct {
		ElapsedSeconds float64 `json:"elapsedSeconds"`
		Acknowledged   int64   `json:"acknowledgedUploads"`
		Errors         int64   `json:"errors"`
		HeapBytes      uint64  `json:"heapBytes"`
		Goroutines     int     `json:"goroutines"`
		PoolAcquired   int32   `json:"poolAcquired"`
		PoolWaitCount  int64   `json:"poolWaitCount"`
		PoolAcquireMs  float64 `json:"poolAcquireMs"`
	}
	var resources []resourceSample
	sample := func() {
		var memory runtime.MemStats
		runtime.ReadMemStats(&memory)
		pool := store.Pool.Stat()
		value := resourceSample{time.Since(clock).Seconds(), requestID.Load(), failures.Load(), memory.HeapAlloc, runtime.NumGoroutine(), pool.AcquiredConns(), pool.EmptyAcquireCount(), float64(pool.AcquireDuration().Microseconds()) / 1000}
		resources = append(resources, value)
		progress, _ := json.MarshalIndent(map[string]any{"synthetic": true, "database": "icaan_test", "requestedMinutes": minutes, "expectedEvents": expectedEvents, "sample": value}, "", "  ")
		if path := os.Getenv("LOAD_REPORT"); path != "" {
			temp := path + ".progress.tmp"
			if e := os.WriteFile(temp, append(progress, '\n'), 0600); e != nil {
				t.Error(e)
			} else if e = os.Rename(temp, path+".progress.json"); e != nil {
				t.Error(e)
			}
		}
		t.Logf("load progress: elapsed=%.0fs acknowledged=%d/%d heap=%.1fMiB errors=%d", value.ElapsedSeconds, value.Acknowledged, expectedEvents, float64(value.HeapBytes)/(1<<20), value.Errors)
	}
	sample()
	monitorCtx, stopMonitor := context.WithCancel(ctx)
	monitorDone := make(chan struct{})
	go func() {
		defer close(monitorDone)
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-monitorCtx.Done():
				return
			case <-ticker.C:
				sample()
			}
		}
	}()
	defer func() { stopMonitor(); <-monitorDone }()
	upload := func(i, cycle int) {
		co2 := float64(799 + cycle)
		if cycle == 0 {
			co2 = 700
		}
		temperature, humidity, pm25 := float64(i%40)-10, float64(i%101), float64(i%20)
		body, _ := json.Marshal(services.Batch{DeviceID: ids[i], Events: []services.Event{{ID: newID(), ObservedAt: time.Now().UTC(), CO2: co2, Temperature: &temperature, Humidity: &humidity, PM25: &pm25, Source: "synthetic-load-test", SchemaVersion: 1, QualityFlags: []string{"SYNTHETIC"}}}})
		start := time.Now()
		for attempt := 0; attempt < 100; attempt++ {
			req, _ := http.NewRequestWithContext(ctx, "POST", server.URL+"/api/v1/measurements/batches", bytes.NewReader(body))
			req.Header.Set("Authorization", "Device "+tokens[i])
			req.Header.Set("Content-Type", "application/json")
			res, e := client.Do(req)
			if e != nil {
				failures.Add(1)
				return
			}
			io.Copy(io.Discard, res.Body)
			res.Body.Close()
			if res.StatusCode == 429 {
				busy.Add(1)
				select {
				case <-ctx.Done():
					failures.Add(1)
					return
				case <-time.After(time.Duration(2000+(i+attempt*17)%1000) * time.Millisecond):
				}
				continue
			}
			if res.StatusCode != 200 {
				failures.Add(1)
				return
			}
			mu.Lock()
			uploadMs = append(uploadMs, float64(time.Since(start).Microseconds())/1000)
			ack[cycle*devices+i] = time.Since(clock).Nanoseconds()
			mu.Unlock()
			requestID.Add(1)
			return
		}
		failures.Add(1)
	}
	began := time.Now()
	var wg sync.WaitGroup
	for i := range ids {
		wg.Add(1)
		go func(i int) { defer wg.Done(); upload(i, 0) }(i)
	}
	wg.Wait()
	burstDuration := time.Since(began)
	burstAcknowledged := requestID.Load()
	burstUploadMs := append([]float64(nil), uploadMs...)
	// Real mixed API load while 1,000 devices report each minute.
	sustainedStarted := time.Now()
	var queryDuration time.Duration
	var queryScheduleMs []float64
	var queryMaxLag, uploadMaxLag time.Duration
	queriesDone := make(chan struct{})
	go func() {
		defer func() { queryDuration = time.Since(sustainedStarted); close(queriesDone) }()
		pacer := loadPacer{sustainedStarted, 50 * time.Millisecond}
		for i := 0; i < 1200*minutes; i++ {
			lag, err := pacer.wait(ctx, i+1)
			if err != nil {
				return
			}
			queryMaxLag = max(queryMaxLag, lag)
			kind := i % 3
			path := "/api/v1/venues/" + venues[i%devices]
			if kind == 1 {
				path += "/history?from=" + time.Now().Add(-time.Hour).UTC().Format(time.RFC3339) + "&to=" + time.Now().Add(time.Second).UTC().Format(time.RFC3339)
			}
			if kind == 2 {
				path = "/api/v1/map/tiles/10/546/342"
			}
			start := time.Now()
			req, _ := http.NewRequestWithContext(ctx, "GET", server.URL+path, nil)
			// Model the same 100 viewers behind the local ingress, with distinct test addresses.
			req.Header.Set("X-Forwarded-For", fmt.Sprintf("192.0.2.%d", 1+i%viewers))
			res, e := client.Do(req)
			if e != nil {
				failures.Add(1)
				continue
			}
			io.Copy(io.Discard, res.Body)
			res.Body.Close()
			if res.StatusCode != 200 {
				failures.Add(1)
				continue
			}
			ms := float64(time.Since(start).Microseconds()) / 1000
			queryScheduleMs = append(queryScheduleMs, float64(time.Since(sustainedStarted.Add(time.Duration(i+1)*50*time.Millisecond)).Microseconds())/1000)
			mu.Lock()
			switch kind {
			case 0:
				detailMs = append(detailMs, ms)
			case 1:
				chartMs = append(chartMs, ms)
			case 2:
				tileMs = append(tileMs, ms)
			}
			mu.Unlock()
		}
	}()
	pacer := loadPacer{sustainedStarted, 60 * time.Millisecond}
	for event := 0; event < devices*minutes; event++ {
		i, cycle := event%devices, event/devices+1
		lag, err := pacer.wait(ctx, event+1)
		if err != nil {
			t.Fatal(err)
		}
		uploadMaxLag = max(uploadMaxLag, lag)
		wg.Add(1)
		go func(i, cycle int) { defer wg.Done(); upload(i, cycle) }(i, cycle)
	}
	wg.Wait()
	uploadDuration := time.Since(sustainedStarted)
	<-queriesDone
	sustainedDuration := time.Since(sustainedStarted)
	deadline := time.Now().Add(10 * time.Second)
	missing := 0
	var liveMs []float64
	for {
		mu.Lock()
		missing = 0
		liveMs = nil
		for _, viewer := range seen {
			for key, at := range ack {
				if at == 0 {
					continue
				} // Failed uploads are reported separately.
				if received := viewer[key]; received != 0 {
					ms := float64(received-at) / 1e6
					if ms < 0 {
						ms = 0
					}
					liveMs = append(liveMs, ms)
				} else {
					missing++
				}
			}
		}
		mu.Unlock()
		if missing == 0 || time.Now().After(deadline) {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	stopMonitor()
	<-monitorDone
	sample()
	var count int
	err = db.QueryRow(ctx, "SELECT count(*) FROM app.measurements WHERE org_id=$1", org).Scan(&count)
	if err != nil {
		t.Fatal(err)
	}
	stats := func(v []float64) map[string]any {
		sort.Float64s(v)
		if len(v) == 0 {
			return map[string]any{"samples": 0}
		}
		return map[string]any{"samples": len(v), "p50Ms": v[len(v)/2], "p95Ms": v[int(float64(len(v)-1)*.95)], "maxMs": v[len(v)-1]}
	}
	sustainedUploadMs := append([]float64(nil), uploadMs[len(burstUploadMs):]...)
	result := map[string]any{
		"synthetic": true, "database": "icaan_test",
		"sourceRevision":  os.Getenv("ICAAN_LOAD_REVISION"),
		"sourceDirty":     os.Getenv("ICAAN_LOAD_DIRTY"),
		"apiSourceSHA256": os.Getenv("ICAAN_LOAD_SOURCE_SHA256"),
		"cacheState":      "Existing local database cache; new isolated fixtures; no cache flush",
		"raceDetector":    true, "resourceSamples": resources,
		"readClientAddresses": viewers, "devices": devices, "viewers": viewers, "events": count,
		"metricsPerEvent": []string{"co2", "temperature", "humidity", "pm25"},
		"expectedEvents":  expectedEvents, "acknowledgedUploads": requestID.Load(),
		"sustainedMinutes": minutes, "sustainedSeconds": sustainedDuration.Seconds(),
		"uploadScheduleSeconds": uploadDuration.Seconds(), "mixedQuerySeconds": queryDuration.Seconds(),
		"maxUploadDispatchLagMs": float64(uploadMaxLag.Microseconds()) / 1000, "maxQueryDispatchLagMs": float64(queryMaxLag.Microseconds()) / 1000,
		"queryCompletionFromSchedule":      stats(queryScheduleMs),
		"achievedSustainedEventsPerSecond": float64(requestID.Load()-burstAcknowledged) / sustainedDuration.Seconds(),
		"burstSeconds":                     burstDuration.Seconds(), "sustainedEventsPerSecond": 1000.0 / 60,
		"uploadWithRetry": stats(uploadMs), "detail": stats(detailMs),
		"burstUploadWithRetry": stats(burstUploadMs), "sustainedUploadWithRetry": stats(sustainedUploadMs),
		"chart": stats(chartMs), "tile": stats(tileMs), "ackToWebSocket": stats(liveMs),
		"missingDeliveries": missing, "retryable429": busy.Load(),
		"errors": failures.Load(), "streamErrors": streamFailures.Load(),
		"elapsedSeconds": time.Since(began).Seconds(), "time": time.Now().UTC(),
		"goVersion": runtime.Version(), "os": runtime.GOOS,
		"arch": runtime.GOARCH, "cpuCount": runtime.NumCPU(),
		"limitations": []string{
			"Local loopback, API and generator share host; other containers running",
			fmt.Sprintf("%d new events, not full 90-day dataset", expectedEvents),
			"WebSocket receipt, not browser paint or physical mobile",
			"Heap/goroutine samples include API and generator; exclude race-detector native memory and database process",
			"Upload timing includes retries; live timing begins after response received, slightly later than database commit",
			"Single run; not a managed production capacity claim",
		},
	}
	raw, _ := json.MarshalIndent(result, "", "  ")
	path := os.Getenv("LOAD_REPORT")
	if path == "" {
		path = "/tmp/icaan-load-report.json"
	}
	if err = os.WriteFile(path, append(raw, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	t.Log(string(raw))
	if count != expectedEvents || requestID.Load() != int64(expectedEvents) || failures.Load() != 0 || streamFailures.Load() != 0 || missing != 0 {
		t.Fatal("mixed load correctness failed")
	}
	if sustainedDuration > time.Duration(minutes)*time.Minute+5*time.Second {
		t.Fatal("sustained workload fell behind the requested rate")
	}
	if queryMaxLag > 5*time.Second || uploadMaxLag > 5*time.Second {
		t.Fatal("load generator missed an offered-load deadline by over five seconds")
	}
	if len(liveMs) == 0 || liveMs[int(float64(len(liveMs)-1)*.95)] > 5000 {
		t.Fatal("WebSocket freshness target failed")
	}
	for _, v := range [][]float64{detailMs, chartMs} {
		if len(v) == 0 || v[int(float64(len(v)-1)*.95)] > 500 {
			t.Fatal("API latency target failed")
		}
	}
}
