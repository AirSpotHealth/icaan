package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"icaan/api/lib/services"
)

// Run only via scripts/participation.py against a new, disposable local clone.
// The real API verifies identities against a loopback test provider. No test
// tokens or provider overrides are compiled into the application.
func TestParticipationBrowser(t *testing.T) {
	if os.Getenv("ICAAN_PARTICIPATION") != "1" {
		t.Skip("requires disposable browser database")
	}
	ctx := context.Background()
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	for _, url := range []string{dsn, os.Getenv("ADMIN_TEST_URL")} {
		cfg, err := pgx.ParseConfig(url)
		if err != nil || cfg.Host != "127.0.0.1" || cfg.Port != 55432 || cfg.Database != "icaan_browser_test" {
			t.Fatal("requires local browser database")
		}
	}
	admin, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if err != nil {
		t.Fatal(err)
	}
	// The temporary fixture key never leaves the loopback test processes.
	appKey := sha256.Sum256([]byte(newID()))
	encoded := base64.RawURLEncoding.EncodeToString(appKey[:])
	t.Setenv("ICAAN_AIRSPOT_HANDOFF_JSON", `{"isolated-app":"`+encoded+`"}`)
	owner, reviewer := newID(), newID()
	_, err = admin.Exec(ctx, "INSERT INTO app.reviewers(subject) VALUES($1)", reviewer)
	defer admin.Close(ctx)
	if err != nil {
		t.Fatal(err)
	}
	store, err := services.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Pool.Close()
	verifyPublicationRollback(t, ctx, admin, store, owner)
	identities := map[string]string{
		"Bearer isolated-reviewer":           reviewer,
		"Bearer isolated-participant":        owner,
		"Bearer isolated-new-google-desktop": newID(),
		"Bearer isolated-new-google-mobile":  newID(),
	}
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, ok := identities[r.Header.Get("Authorization")]
		if !ok {
			w.WriteHeader(401)
			return
		}
		write(w, 200, map[string]string{"id": id})
	}))
	defer auth.Close()
	liveFixtures := []string{"ICAAN_TEST_APP_KEY=" + encoded}
	for _, profile := range []string{"desktop", "mobile"} {
		org, venue, device, key := newID(), newID(), newID(), newID()+newID()
		hash := sha256.Sum256([]byte(key))
		exec := func(sql string, args ...any) {
			if _, err := admin.Exec(ctx, sql, args...); err != nil {
				t.Fatal(err)
			}
		}
		exec("INSERT INTO app.organizations(id,name) VALUES($1,'Isolated browser device')", org)
		exec("INSERT INTO app.venues(id,org_id,name,location,status) VALUES($1,$2,'Isolated live sensor',ST_SetSRID(ST_MakePoint(144.9,-37.8),4326),'public')", venue, org)
		exec("INSERT INTO app.devices(id,org_id,key_hash,auto_publish) VALUES($1,$2,$3,true)", device, org, hex.EncodeToString(hash[:]))
		exec("INSERT INTO app.assignments VALUES($1,$2,tstzrange(now()-interval '3 days',NULL))", device, venue)
		liveFixtures = append(liveFixtures, "ICAAN_SENSOR_"+profile+"="+device+","+key+","+venue)
	}
	for _, auto := range []bool{false, true} {
		suite := "participation.spec.ts"
		if auto {
			suite = "automatic.spec.ts"
		}
		service := New(store, Config{Origin: "http://127.0.0.1:3300", AuthURL: auth.URL, AuthKey: "isolated", TrustProxy: true, AutoApproveSubmissions: auto})
		api := httptest.NewServer(service.Handler())
		watchCtx, cancel := context.WithCancel(ctx)
		go service.Watch(watchCtx)
		defer api.Close()
		cmd := exec.Command("pnpm", "exec", "playwright", "test", "--config", "playwright.workspace.config.ts", "--reporter=line", suite)
		cmd.Dir = "../../../.."
		cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"), "ICAAN_BROWSER_API=" + api.URL, "CI=1"}
		cmd.Env = append(cmd.Env, liveFixtures...)
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		err = cmd.Run()
		cancel()
		if err != nil {
			t.Fatal(err)
		}
	}
}

// Fail the last publication step in the empty clone before starting the API.
func verifyPublicationRollback(t *testing.T, ctx context.Context, admin *pgx.Conn, store *services.Store, owner string) {
	t.Helper()
	_, err := admin.Exec(ctx, `CREATE FUNCTION app.block_test_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'isolated outbox failure'; END $$;
 CREATE TRIGGER fail_publication BEFORE INSERT ON app.outbox FOR EACH ROW EXECUTE FUNCTION app.block_test_outbox();`)
	if err != nil {
		t.Fatal(err)
	}
	v := 42.0
	guest := services.GuestSubmissionInput{ID: newID(), Name: "Rollback guest", Latitude: -33, Longitude: 151, Humidity: &v, ObservedAt: time.Now().UTC()}
	signed := services.Submission{ID: newID(), Name: "Rollback account", Latitude: -33, Longitude: 151, Humidity: &v, ObservedAt: guest.ObservedAt}
	bucket := digest("isolated guest")
	_, err = store.SubmitGuest(ctx, bucket, "", guest, true)
	if err == nil || !strings.Contains(err.Error(), "isolated outbox failure") {
		t.Fatalf("guest did not reach outbox: %v", err)
	}
	_, err = store.SaveSubmission(ctx, owner, &signed, true)
	if err == nil || !strings.Contains(err.Error(), "isolated outbox failure") {
		t.Fatalf("account did not reach outbox: %v", err)
	}
	var empty bool
	err = admin.QueryRow(ctx, `SELECT NOT EXISTS(SELECT FROM app.submissions)
 AND NOT EXISTS(SELECT FROM app.measurements)
 AND NOT EXISTS(SELECT FROM app.venues)
 AND NOT EXISTS(SELECT FROM app.latest)
 AND NOT EXISTS(SELECT FROM app.guest_submission_rate WHERE ip_hash=$1)`, bucket).Scan(&empty)
	if err != nil || !empty {
		t.Fatal("incomplete rollback", err)
	}
	if _, err = admin.Exec(ctx, `DROP TRIGGER fail_publication ON app.outbox; DROP FUNCTION app.block_test_outbox();`); err != nil {
		t.Fatal(err)
	}
}
