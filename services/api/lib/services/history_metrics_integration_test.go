package services

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestHistoryMetricSummariesAndArchive(t *testing.T) {
	if os.Getenv("INTEGRATION_DATABASE_URL") == "" {
		t.Skip("requires isolated icaan_test database")
	}
	cfg, err := pgx.ParseConfig(os.Getenv("ADMIN_TEST_URL"))
	if err != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	ctx := context.Background()
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx) // Every fixture, role change and archive simulation is rolled back.
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := tx.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	org, venue, device := testID(), testID(), testID()
	start := time.Now().UTC().Add(-72 * time.Hour).Truncate(time.Hour)
	exec("INSERT INTO app.organizations(id,name) VALUES($1,'SYNTHETIC metric history test')", org)
	exec("INSERT INTO app.venues(id,org_id,name,location,status) VALUES($1,$2,'SYNTHETIC metric history test',ST_SetSRID(ST_MakePoint(0,0),4326),'public')", venue, org)
	for _, row := range []struct {
		co2                any
		temp, humidity, pm any
		published          bool
	}{
		{nil, nil, 30.0, nil, true}, {600, -5.0, 0.0, nil, true}, {700, 5.0, nil, 0.0, true}, {800, nil, 60.0, nil, true}, {1000, 100.0, 100.0, 100.0, false},
	} {
		exec("INSERT INTO app.measurements(org_id,venue_id,device_id,event_id,observed_at,co2,temperature,humidity,pm25,source,published) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'isolated-test',$10)", org, venue, device, testID(), start.Add(time.Minute), row.co2, row.temp, row.humidity, row.pm, row.published)
	}
	check := func(stage string) {
		t.Helper()
		exec("SET LOCAL ROLE icaan_api")
		var p HistoryPoint
		e := tx.QueryRow(ctx, "SELECT * FROM app.public_history_metrics($1,$2,$3)", venue, start, start.Add(time.Hour)).Scan(&p.Time, &p.CO2, &p.Count, &p.Temperature, &p.TemperatureCount, &p.Humidity, &p.HumidityCount, &p.PM25, &p.PM25Count)
		if e != nil || (p.CO2 == nil || *p.CO2 != 700) || p.Count != 3 || p.Temperature == nil || *p.Temperature != 0 || p.TemperatureCount != 2 || p.Humidity == nil || *p.Humidity != 30 || p.HumidityCount != 3 || p.PM25 == nil || *p.PM25 != 0 || p.PM25Count != 1 {
			t.Fatalf("%s: %+v %v", stage, p, e)
		}
		exec("RESET ROLE")
	}
	check("raw with pending exclusion")
	exec("SELECT app.refresh_summaries($1::timestamptz,$2::timestamptz)", start.Add(30*time.Minute), start.Add(31*time.Minute))
	var samples int64
	var sum float64
	if e := tx.QueryRow(ctx, "SELECT temperature_sum,temperature_samples FROM app.daily WHERE venue_id=$1", venue).Scan(&sum, &samples); e != nil || sum != 0 || samples != 2 {
		t.Fatalf("daily: %v %v %v", sum, samples, e)
	}
	exec("DELETE FROM app.summary_dirty WHERE day=time_bucket(INTERVAL '1 day',$1::timestamptz)", start)
	check("clean summaries after partial refresh")
	exec("INSERT INTO app.summary_dirty VALUES(time_bucket(INTERVAL '1 day',$1::timestamptz)) ON CONFLICT DO NOTHING", start)
	check("dirty raw fallback")
	// Simulate verified retention inside the rollback-only test transaction.
	exec("INSERT INTO app.archive_manifests VALUES($1,'isolated',repeat('0',64),4,now(),$2,$3)", testID(), start, start.Add(time.Hour))
	exec("DELETE FROM app.measurements WHERE venue_id=$1", venue)
	check("preserved summaries after raw removal")
	exec("UPDATE app.venues SET status='private' WHERE id=$1", venue)
	exec("SET LOCAL ROLE icaan_api")
	if e := tx.QueryRow(ctx, "SELECT count(*) FROM app.public_history_metrics($1,$2,$3)", venue, start, start.Add(time.Hour)).Scan(&samples); e != nil || samples != 0 {
		t.Fatalf("private history leaked: %d %v", samples, e)
	}
	exec("RESET ROLE")
	exec("UPDATE app.venues SET status='public' WHERE id=$1", venue)
	exec("UPDATE app.hourly SET temperature_sum=0,temperature_samples=0,humidity_sum=0,humidity_samples=0,pm25_sum=0,pm25_samples=0 WHERE venue_id=$1", venue)
	var temperature *float64
	if e := tx.QueryRow(ctx, "SELECT temperature,temperature_count FROM app.public_history_metrics($1,$2,$3)", venue, start, start.Add(time.Hour)).Scan(&temperature, &samples); e != nil || temperature != nil || samples != 0 {
		t.Fatalf("legacy summaries invented values: %v %d %v", temperature, samples, e)
	}
}
