package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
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

func TestOrganizationContributions(t *testing.T) {
	if os.Getenv("INTEGRATION_DATABASE_URL") == "" {
		t.Skip("isolated database required")
	}
	ctx := context.Background()
	for _, name := range []string{"INTEGRATION_DATABASE_URL", "ADMIN_TEST_URL"} {
		cfg, err := pgx.ParseConfig(os.Getenv(name))
		if err != nil || cfg.Database != "icaan_test" || (cfg.Host != "localhost" && cfg.Host != "127.0.0.1") {
			t.Fatal("isolated local database required")
		}
	}
	admin, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	store, err := services.New(ctx, os.Getenv("INTEGRATION_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := admin.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	token := strings.ReplaceAll(newID()+newID(), "-", "")
	digest := sha256.Sum256([]byte(token))
	org, venue := newID(), newID()
	exec("INSERT INTO app.organizations(id,name) VALUES($1,'Synthetic integration')", org)
	exec("INSERT INTO app.contribution_keys VALUES($1,$2,true,false)", hex.EncodeToString(digest[:]), org)
	exec("INSERT INTO app.contribution_sources VALUES($1,'raven-csv','Raven Clean Air Map','AirSpot','CSV import',NULL,'isolated'),($1,'airspot-device','AirSpot','AirSpot','Device',NULL,'isolated')", org)
	exec("INSERT INTO app.venues(id,org_id,name,location,status,listed_without_readings) VALUES($1,$2,$3,ST_SetSRID(ST_MakePoint(10,20),4326),'public',true)", venue, org, venue)
	handler := New(store, Config{}).Handler()
	now := time.Now().UTC().Add(-time.Hour)
	sample := func(at time.Time, code string) map[string]any {
		return map[string]any{"id": newID(), "sourceCode": code, "name": venue, "observedAt": at, "receivedAt": now.Add(time.Minute), "latitude": 20, "longitude": 10, "co2": 712, "deviceRef": org}
	}
	post := func(key string, status int, items ...map[string]any) string {
		t.Helper()
		data, _ := json.Marshal(items)
		r := httptest.NewRequest(http.MethodPost, "/api/v1/contributions", bytes.NewReader(data))
		r.Header.Set("Authorization", "Organization "+key)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("wanted %d got %d %s", status, w.Code, w.Body.String())
		}
		var m map[string]string
		json.Unmarshal(w.Body.Bytes(), &m)
		return m[items[0]["id"].(string)]
	}
	item := sample(now, "raven-csv")
	post(strings.Repeat("0", 64), 403, item)
	post(token, 403, item, sample(now.Add(time.Minute), "unregistered"))
	item["originalSource"] = "forged"
	post(token, 422, item)
	delete(item, "originalSource")
	if post(token, 200, item) != "published" || post(token, 200, item) != "duplicate" {
		t.Fatal("publish or replay failed")
	}
	item["sourceCode"] = "airspot-device"
	if post(token, 200, item) != "conflict" {
		t.Fatal("reattribution accepted")
	}
	if post(token, 200, sample(now.Add(-59*time.Second), "airspot-device")) != "skipped" {
		t.Fatal("frequency")
	}
	if post(token, 200, sample(now.Add(-time.Minute), "airspot-device")) != "published" {
		t.Fatal("late event")
	}
	detail, err := store.Detail(ctx, venue)
	if err != nil || detail.Credit == nil || detail.Credit.OriginalSource != "Raven Clean Air Map" || detail.Credit.Contributor != "AirSpot" || len(detail.Credit.VenueSources) != 2 {
		t.Fatalf("credit %+v %v", detail.Credit, err)
	}
	pending := sample(now.Add(time.Minute), "raven-csv")
	pending["needsReview"] = true
	if post(token, 200, pending) != "review" {
		t.Fatal("review bypassed")
	}
	exec("UPDATE app.contribution_receipts SET reviewed_venue=$1 WHERE event_id=$2", venue, pending["id"])
	if post(token, 200, pending) != "published" {
		t.Fatal("approved retry failed")
	}
	exec("UPDATE app.contribution_keys SET revoked=true WHERE org_id=$1", org)
	post(token, 403, pending)
	exec("UPDATE app.venues SET status='private' WHERE id=$1", venue)
	if _, err := store.Detail(ctx, venue); err == nil {
		t.Fatal("private credit leaked")
	}
}
