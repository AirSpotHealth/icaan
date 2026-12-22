package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"icaan/api/lib/services"
)

const fixturePool = "ap-southeast-2_fixture"

type localAccounts struct {
	handler      http.Handler
	store        *services.Store
	db           *pgx.Conn
	tokens       sync.Map
	deleteStatus int
}

func localControls(t *testing.T) *localAccounts {
	t.Helper()
	if os.Getenv("ADMIN_TEST_URL") == "" {
		t.Skip("requires isolated local database")
	}
	ctx := context.Background()
	for _, name := range []string{"INTEGRATION_DATABASE_URL", "ADMIN_TEST_URL"} {
		cfg, e := pgx.ParseConfig(os.Getenv(name))
		if e != nil || cfg.Host != "127.0.0.1" || (cfg.Database != "icaan_controls_test" &&
			!(cfg.Database == "icaan_browser_test" && os.Getenv("ICAAN_PARTICIPATION") == "1" && os.Getenv("ICAAN_CONTROL_PREVIEW") != "1")) {
			t.Skip("requires local icaan_controls_test")
		}
	}
	store, e := services.New(ctx, os.Getenv("INTEGRATION_DATABASE_URL"))
	if e != nil {
		t.Fatal(e)
	}
	db, e := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { db.Close(ctx); store.Pool.Close() })
	a := &localAccounts{store: store, db: db, deleteStatus: 200}
	s := New(store, Config{CognitoPool: fixturePool, CognitoClient: "web", Origin: "http://127.0.0.1:3300", AutoApproveSubmissions: true, AutoApproveOrgs: true})
	s.cognitoTransport = cognitoTransport(a.roundTrip)
	a.handler = s.Handler()
	return a
}
func (a *localAccounts) roundTrip(r *http.Request) (*http.Response, error) {
	var body map[string]string
	status, data := 400, "{}"
	if r.URL.String() == cognitoEndpoint && json.NewDecoder(r.Body).Decode(&body) == nil {
		user, ok := a.tokens.Load(body["AccessToken"])
		switch strings.TrimPrefix(r.Header.Get("X-Amz-Target"), "AWSCognitoIdentityProviderService.") {
		case "GetUser":
			if ok {
				sub := user.(string)
				name := sub
				if strings.HasPrefix(sub, "00000000-") {
					name = "Google_" + sub
				}
				status, data = 200, `{"Username":"`+name+`","UserAttributes":[{"Name":"email_verified","Value":"true"},{"Name":"email","Value":"reviewer@example.test"},{"Name":"sub","Value":"`+sub+`"}]}`
			}
		case "DeleteUser":
			if ok {
				status = a.deleteStatus
			}
		case "ForgotPassword", "ConfirmForgotPassword":
			if body["ClientId"] == "web" && services.UUID(body["Username"]) && (strings.HasSuffix(r.Header.Get("X-Amz-Target"), ".ForgotPassword") || body["ConfirmationCode"] == "654321" && len(body["Password"]) >= 8) {
				status = 200
			}
		}
	}
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(data))}, nil
}
func (a *localAccounts) token(sub, family string, age time.Duration) string {
	claims, _ := json.Marshal(map[string]any{"iss": cognitoEndpoint + fixturePool, "sub": sub, "client_id": "web", "token_use": "access", "origin_jti": family, "auth_time": time.Now().Add(-age).Unix(), "exp": time.Now().Add(8 * time.Hour).Unix(), "jti": newID()})
	token := "fixture." + base64.RawURLEncoding.EncodeToString(claims) + ".test"
	a.tokens.Store(token, sub)
	return token
}
func (a *localAccounts) request(token, body string) *httptest.ResponseRecorder {
	method, path := "GET", "/api/v1/profile"
	if body != "" {
		method, path = "POST", "/api/v1/account/settings"
	}
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+token)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	a.handler.ServeHTTP(w, r)
	return w
}
func TestAccountControls(t *testing.T) {
	a := localControls(t)
	ctx := context.Background()
	call := func(token, body string, status int) services.AccountControls {
		t.Helper()
		w := a.request(token, body)
		if w.Code != status {
			t.Fatalf("expected %d, got %d %s", status, w.Code, w.Body)
		}
		var result struct{ Identity services.AccountControls }
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result.Identity
	}
	sub, family := newID(), newID()
	login := func(id string) string { return a.token(id, newID(), time.Minute) }
	first, second, other := login(sub), a.token(sub, family, time.Minute), login(newID())
	call(first, "", 200)
	sessions := call(second, "", 200).Sessions
	if len(sessions) != 2 || !sessions[0].Current {
		t.Fatal("expected two sessions")
	}
	revoke := `{"action":"revoke","id":"` + sessions[0].ID + `"}`
	call(other, revoke, 403)
	call(second, revoke, 400)
	call(first, revoke, 200)
	call(second, "", 401)
	call(a.token(sub, family, time.Minute), "", 401)
	call(other, "", 200)
	call(other, `{"action":"logout"}`, 200)
	call(other, "", 401)
	call(login("00000000-"+newID()[9:]), `{"action":"reset"}`, 409)
	call(first, `{"action":"reset"}`, 200)
	call(first, `{"action":"confirm","code":"111111","password":"TestOnly123!"}`, 400)
	call(first, `{"action":"confirm","code":"654321","password":"TestOnly123!"}`, 200)
	call(first, "", 401)
	call(login(sub), "", 401)
	sub = newID()
	first = login(sub)
	subject, e := a.store.ResolveCognitoIdentity(ctx, cognitoEndpoint+fixturePool, sub)
	if e != nil {
		t.Fatal(e)
	}
	call(first, `{"action":"credit","id":"on"}`, 409)
	username := "tester" + sub[:8]
	if _, e = a.store.UpsertProfile(ctx, subject, username, "Tester"); e != nil {
		t.Fatal(e)
	}
	if !call(first, `{"action":"credit","id":"on"}`, 200).Credit {
		t.Fatal("missing credit")
	}
	co2 := 500.0
	id := newID()
	_, e = a.store.SaveSubmission(ctx, subject, &services.Submission{ID: id, Name: "Museum " + sub[:8], Address: sub[:8] + " Test Road", CO2: &co2, Instrument: "Monitor", Latitude: -33.89, Longitude: 151.23, ObservedAt: time.Now().UTC().Add(-time.Minute)}, true)
	if e != nil {
		t.Fatal(e)
	}
	credit := func(want bool) {
		t.Helper()
		var label string
		if e := a.db.QueryRow(ctx, "select coalesce(app.public_credit(published_venue)::text,'') from app.submissions where subject=$1 and id=$2", subject, id).Scan(&label); e != nil {
			t.Fatal(e)
		}
		if strings.Contains(label, "@"+username) != want {
			t.Fatalf("credit mismatch %s", label)
		}
	}
	credit(true)
	call(first, `{"action":"credit","id":"off"}`, 200)
	credit(false)
	call(first, `{"action":"credit","id":"on"}`, 200)
	credit(false)
	del := `{"action":"delete","confirmation":"DELETE"}`
	call(first, `{"action":"delete"}`, 400)
	call(a.token(sub, newID(), 11*time.Minute), del, 403)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := a.db.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	reviewer := newID()
	exec("insert into app.reviewers values($1)", reviewer)
	defer exec("delete from app.reviewers where subject=$1", reviewer)
	id = newID()
	_, e = a.store.SaveSubmission(ctx, subject, &services.Submission{ID: id, Name: "Library " + sub[:8], Address: sub[:8] + " Test Street", CO2: &co2, Instrument: "Monitor", Latitude: -32.89, Longitude: 151.23, ObservedAt: time.Now().UTC().Add(-time.Minute)}, false)
	if e != nil {
		t.Fatal(e)
	}
	exec("insert into app.submission_photos(subject,submission_id,content_type,data) values ($1,$2,'image/jpeg',$3)", subject, id, []byte("local photo fixture"))
	if _, e = a.store.Review(ctx, reviewer, &services.ReviewDecision{Subject: subject, ID: id, Decision: "published", MatchChoice: "new"}); e != nil {
		t.Fatal(e)
	}
	credit(true)
	org := newID()
	exec("insert into app.organizations(id,name) values($1,'Test organization')", org)
	addOwner := "insert into app.identities(subject,org_id,role) values($1,$2,'owner')"
	exec(addOwner, subject, org)
	call(first, del, 409)
	exec(addOwner, newID(), org)
	call(first, del, 200)
	call(first, "", 401)
	var clean bool
	if e := a.db.QueryRow(ctx, "select not exists(select from app.profiles where subject=$1) and not exists(select from app.identities where subject=$1) and not exists(select from app.submissions where subject=$1) and not exists(select from app.submission_photos where subject=$1) and not exists(select from app.personal_credit where subject=$1) and exists(select from app.measurements where event_id=$2 and published)", subject, id).Scan(&clean); e != nil || !clean {
		t.Fatal("cleanup", e)
	}
	first = login(newID())
	a.deleteStatus = 400
	call(first, del, 400)
	call(first, "", 200)
	a.deleteStatus = 503
	call(first, del, 503)
	call(first, "", 401)
}

// Explicitly opt in to a loopback-only server. The provider never leaves the test binary.
func TestLocalAccountPreview(t *testing.T) {
	if os.Getenv("ICAAN_CONTROL_PREVIEW") != "1" {
		t.Skip("manual preview only")
	}
	a := localControls(t)
	mux := http.NewServeMux()
	mux.Handle("/", a.handler)
	mux.HandleFunc("GET /local-preview", func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "127.0.0.1:3315" {
			http.Error(w, "Local only", 403)
			return
		}
		sub := newID()
		id, e := a.store.ResolveCognitoIdentity(r.Context(), cognitoEndpoint+fixturePool, sub)
		if e == nil {
			_, e = a.store.UpsertProfile(r.Context(), id, "review"+sub[:8], "Local Reviewer")
		}
		if e != nil || a.request(a.token(sub, newID(), time.Hour), "").Code != 200 {
			http.Error(w, "Preview unavailable", 503)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "icaan_session", Value: a.token(sub, newID(), 0), Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode})
		http.Redirect(w, r, "http://127.0.0.1:3300/account", 302)
	})
	srv := http.Server{Addr: "127.0.0.1:3315", Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	t.Fatal(srv.ListenAndServe())
}

func TestAccountControlsLastReviewer(t *testing.T) {
	a := localControls(t)
	ctx := context.Background()
	sub := newID()
	id, e := a.store.ResolveCognitoIdentity(ctx, cognitoEndpoint+fixturePool, sub)
	if e != nil {
		t.Fatal(e)
	}
	// Isolate the reviewer set in a transaction rolled back even on failure.
	token := a.token(sub, newID(), 0)
	w := a.request(token, "")
	var data struct{ Identity services.AccountControls }
	if json.Unmarshal(w.Body.Bytes(), &data) != nil || len(data.Identity.Sessions) != 1 {
		t.Fatal("no current session")
	}
	tx, e := a.db.Begin(ctx)
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback(ctx)
	for _, q := range []string{"delete from app.reviewers", "insert into app.reviewers(subject) values ('" + id + "')", "set local role icaan_api", "set local app.subject='" + id + "'"} {
		if _, e = tx.Exec(ctx, q); e != nil {
			t.Fatal(e)
		}
	}
	var reason string
	if e = tx.QueryRow(ctx, "select app.account_action($1,'prepare',null)->>'blocked'", data.Identity.Sessions[0].ID).Scan(&reason); e != nil || reason != "reviewer" {
		t.Fatal(reason, e)
	}
}
