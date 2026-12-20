package httpapi

// This entry point, its identities and its monitor do not exist in the API binary.
import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"icaan/api/lib/services"
)

func TestLocalDemo(t *testing.T) {
	if os.Getenv("ICAAN_DEMO") != "1" {
		t.Skip("use python3 scripts/demo.py")
	}
	ctx := context.Background()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, key := range []string{"ADMIN_TEST_URL", "INTEGRATION_DATABASE_URL"} {
		c, err := pgx.ParseConfig(os.Getenv(key))
		if err != nil || c.Host != "127.0.0.1" || c.Port != 55439 || c.Database != "icaan_demo_test" {
			t.Fatal("requires private demo database")
		}
	}
	db, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	check(err)
	defer db.Close(ctx)
	var empty bool
	check(db.QueryRow(ctx, "SELECT NOT EXISTS(SELECT FROM app.venues) AND NOT EXISTS(SELECT FROM app.identities) AND NOT EXISTS(SELECT FROM app.reviewers) AND NOT EXISTS(SELECT FROM app.measurements)").Scan(&empty))
	if !empty {
		t.Fatal("demo requires a fresh database")
	}
	reviewer, owner := newID(), newID()
	_, err = db.Exec(ctx, "INSERT INTO app.reviewers(subject) VALUES($1)", reviewer)
	check(err)
	store, err := services.New(ctx, os.Getenv("INTEGRATION_DATABASE_URL"))
	check(err)
	defer store.Pool.Close()
	// Seed a single published point through the same service layer as other sensors.
	seed := newID()
	org, err := store.RegisterOrganization(ctx, seed, services.OrgRegistrationInput{Name: "Local demo network"})
	check(err)
	_, err = store.ReviewOrganization(ctx, reviewer, org.ID, "approved", "")
	check(err)
	key, err := store.CreateOrgDevice(ctx, seed, org.ID, "Demo")
	check(err)
	name, lat, lng := "Demo library · simulated", -33.88, 151.2
	_, err = store.SensorSetup(ctx, seed, org.ID, key.ID, &services.SensorAssignment{Name: &name, Latitude: &lat, Longitude: &lng, AutoPublish: true})
	check(err)
	principal, err := store.Device(ctx, key.APIKey)
	check(err)
	_, err = store.Ingest(ctx, principal, services.Batch{DeviceID: key.ID, Events: []services.Event{{ID: newID(), ObservedAt: time.Now().UTC(), CO2: 625, QualityFlags: []string{}, SchemaVersion: 1, Source: "Isolated demo"}}})
	check(err)
	const web = "http://127.0.0.1:3380"
	tokens := map[string]string{"owner": newID(), "reviewer": newID()}
	users := map[string]string{"Bearer " + tokens["owner"]: owner, "Bearer " + tokens["reviewer"]: reviewer}
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, ok := users[r.Header.Get("Authorization")]
		if !ok {
			w.WriteHeader(401)
			return
		}
		write(w, 200, map[string]string{"id": id})
	}))
	defer auth.Close()
	api := New(store, Config{Origin: web, AuthURL: auth.URL, AuthKey: "local", AutoApproveSubmissions: true})
	go api.Watch(ctx)
	mux := http.NewServeMux()
	mux.Handle("/", api.Handler())
	mux.HandleFunc("GET /measures/current", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"rco2": 713, "atmp": 23.5, "rhum": 47, "pm02": 0, "simulated": true})
	})
	mux.HandleFunc("POST /demo/{role}", func(w http.ResponseWriter, r *http.Request) {
		role := r.PathValue("role")
		token, ok := tokens[role]
		if !ok || r.Header.Get("Origin") != web {
			w.WriteHeader(403)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "icaan_session", Value: token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
		target := "/organizations"
		if role == "reviewer" {
			target = "/review"
		}
		http.Redirect(w, r, web+target, http.StatusSeeOther)
	})
	const addr = "127.0.0.1:3381"
	server := http.Server{Addr: addr, ReadHeaderTimeout: 5 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != addr {
			w.WriteHeader(403)
			return
		}
		mux.ServeHTTP(w, r)
	})}
	check(server.ListenAndServe())
}
