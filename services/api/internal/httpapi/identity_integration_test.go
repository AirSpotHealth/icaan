package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"icaan/api/lib/services"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
)

// Deliberately unsigned local fixtures: only the isolated provider recognises
// these exact strings. This does not claim a real Supabase lifecycle test.
func fixtureIdentityToken(issuer, subject string) string {
	data, _ := json.Marshal(map[string]string{"iss": issuer, "sub": subject})
	return "fixture." + base64.RawURLEncoding.EncodeToString(data) + ".unsigned"
}

func TestLegacyIdentityBridgeHTTP(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated database required")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || cfg.Database != "icaan_test" {
		t.Fatal("isolated test database required")
	}
	ctx := context.Background()
	store, err := services.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Pool.Close()
	admin, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	source, target := newID(), newID()
	var hits atomic.Int32
	var status atomic.Int32
	status.Store(200)
	provider := func(key string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			if r.URL.Path != "/auth/v1/user" || r.Header.Get("apikey") != key || r.Header.Get("Authorization") != "Bearer "+fixtureIdentityToken("http://"+r.Host+"/auth/v1", source) {
				w.WriteHeader(401)
				return
			}
			if status.Load() != 200 {
				w.WriteHeader(int(status.Load()))
				return
			}
			write(w, 200, map[string]string{"id": source})
		}))
	}
	primary, legacy := provider("primary-fixture"), provider("legacy-fixture")
	defer primary.Close()
	defer legacy.Close()
	config := Config{AuthURL: primary.URL, AuthKey: "primary-fixture", LegacyAuthURL: legacy.URL, LegacyAuthKey: "legacy-fixture"}
	handler := New(store, config).Handler()
	send := func(token string, expected int, reviewer bool) {
		t.Helper()
		r := httptest.NewRequest("GET", "/api/v1/account", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != expected {
			t.Fatal("unexpected status", w.Code, expected)
		}
		if expected == 200 {
			var body map[string]bool
			if json.Unmarshal(w.Body.Bytes(), &body) != nil || body["canReview"] != reviewer {
				t.Fatal("wrong identity privileges")
			}
		}
	}
	defer admin.Exec(ctx, "DELETE FROM app.identity_links WHERE source_subject=$1", source)
	defer admin.Exec(ctx, "DELETE FROM app.reviewers WHERE subject=$1 OR subject=$2", source, target)
	if _, err = admin.Exec(ctx, "INSERT INTO app.reviewers VALUES($1)", source); err != nil {
		t.Fatal(err)
	}
	primaryToken := fixtureIdentityToken(primary.URL+"/auth/v1", source)
	legacyToken := fixtureIdentityToken(legacy.URL+"/auth/v1", source)
	send(primaryToken, 200, true)
	send(legacyToken, 401, false) // Equal UUID at a different issuer inherits nothing.
	for _, token := range []string{"bad", "fixture.!!!!.unsigned", fixtureIdentityToken("https://untrusted.invalid/auth/v1", source), fixtureIdentityToken(primary.URL+"/auth/v1", "bad-subject")} {
		before := hits.Load()
		send(token, 401, false)
		if hits.Load() != before {
			t.Fatal("untrusted issuer/malformed token sent upstream")
		}
	}
	send(legacyToken+"tampered", 401, false) // Claims alone do not authenticate.
	if _, err = admin.Exec(ctx, `INSERT INTO app.identity_links(source_issuer,source_subject,target_issuer,target_subject,decision_reference) VALUES($1,$2,$3,$4,'isolated test fixture')`, legacy.URL+"/auth/v1", source, primary.URL+"/auth/v1", target); err != nil {
		t.Fatal(err)
	}
	send(legacyToken, 200, false) // Maps to the explicit target, not the source UUID.
	orgA, orgB, deviceA, deviceB := newID(), newID(), newID(), newID()
	defer admin.Exec(ctx, "DELETE FROM app.organizations WHERE id=$1 OR id=$2", orgA, orgB)
	defer admin.Exec(ctx, "DELETE FROM app.devices WHERE id=$1 OR id=$2", deviceA, deviceB)
	defer admin.Exec(ctx, "DELETE FROM app.identities WHERE org_id=$1 OR org_id=$2", orgA, orgB)
	if _, err = admin.Exec(ctx, "INSERT INTO app.organizations(id,name) VALUES($1,'Isolated identity A'),($2,'Isolated identity B')", orgA, orgB); err != nil {
		t.Fatal(err)
	}
	if _, err = admin.Exec(ctx, "INSERT INTO app.devices(id,org_id,key_hash) VALUES($1,$2,gen_random_uuid()::text),($3,$4,gen_random_uuid()::text)", deviceA, orgA, deviceB, orgB); err != nil {
		t.Fatal(err)
	}
	if _, err = admin.Exec(ctx, "INSERT INTO app.identities(subject,org_id,role) VALUES($1,$2,'owner'),($3,$4,'editor')", source, orgA, target, orgB); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("POST", "/api/v1/measurements/batches", nil)
	request.Header.Set("Authorization", "Bearer "+legacyToken)
	server := New(store, config)
	if _, err = server.principal(request, deviceA); err == nil {
		t.Fatal("legacy source UUID inherited primary tenant access")
	}
	if principal, err := server.principal(request, deviceB); err != nil || principal.OrgID != orgB || principal.Subject != target {
		t.Fatal("mapped tenant access unavailable", err)
	}
	if _, err = admin.Exec(ctx, "DELETE FROM app.identities WHERE subject=$1 AND org_id=$2", target, orgB); err != nil {
		t.Fatal(err)
	}
	if _, err = server.principal(request, deviceB); err == nil {
		t.Fatal("revoked tenant membership still accepted")
	}
	if _, err = admin.Exec(ctx, "INSERT INTO app.reviewers VALUES($1)", target); err != nil {
		t.Fatal(err)
	}
	send(legacyToken, 200, true)
	if _, err = admin.Exec(ctx, "DELETE FROM app.reviewers WHERE subject=$1", target); err != nil {
		t.Fatal(err)
	}
	send(legacyToken, 200, false) // No role cache; revocation applies next request.
	if _, err = store.ResolveLegacyIdentity(ctx, legacy.URL+"/auth/v1", source, "https://different.example/auth/v1"); err != pgx.ErrNoRows {
		t.Fatal("mapping reused with a different target provider")
	}
	if _, err = store.Pool.Exec(ctx, "UPDATE app.identity_links SET target_subject=$1", source); err == nil {
		t.Fatal("runtime can edit identity mappings")
	}
	if _, err = store.Pool.Exec(ctx, "SELECT * FROM app.identity_links"); err == nil {
		t.Fatal("runtime can enumerate mappings")
	}
	for _, code := range []int32{429, 503} {
		status.Store(code)
		send(legacyToken, 503, false)
	}
	status.Store(200)
	if _, err = admin.Exec(ctx, "UPDATE app.identity_links SET revoked_at=now() WHERE source_subject=$1", source); err != nil {
		t.Fatal(err)
	}
	send(legacyToken, 401, false)
	send(primaryToken, 200, true)
}

func TestCognitoSubjectMigration(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated database required")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || cfg.Database != "icaan_test" {
		t.Fatal("isolated test database required")
	}
	ctx := context.Background()
	store, err := services.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Pool.Close()
	admin, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	issuer, source, target := cognitoEndpoint+"ap-southeast-2_fixture", newID(), newID()
	fresh, err := store.ResolveCognitoIdentity(ctx, issuer, source)
	if err != nil || !services.UUID(fresh) || fresh == source {
		t.Fatalf("new verified user: %v", err)
	}
	if again, err := store.ResolveCognitoIdentity(ctx, issuer, source); err != nil || again != fresh {
		t.Fatal("new ID changed")
	}
	if _, err = admin.Exec(ctx, "INSERT INTO app.identity_links(source_issuer,source_subject,target_issuer,target_subject,decision_reference) VALUES($1,$2,'former',$3,'isolated fixture')", issuer, source, target); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec(ctx, "DELETE FROM app.identity_links WHERE source_subject=$1", source)
	if mapped, err := store.ResolveCognitoIdentity(ctx, issuer, source); err != nil || mapped != target {
		t.Fatalf("migrated subject: %v", err)
	}
	if _, err = admin.Exec(ctx, "UPDATE app.identity_links SET revoked_at=now() WHERE source_subject=$1", source); err != nil {
		t.Fatal(err)
	}
	if _, err = store.ResolveCognitoIdentity(ctx, issuer, source); err != pgx.ErrNoRows {
		t.Fatal("revocation did not block login")
	}
}
