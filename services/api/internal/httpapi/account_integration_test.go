package httpapi

import (
	"context"
	"encoding/json"
	"icaan/api/lib/services"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestAccountCapabilitiesHTTP(t *testing.T) {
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
	subject, other := newID(), newID()
	defer admin.Exec(ctx, "DELETE FROM app.reviewers WHERE subject=$1 OR subject=$2", subject, other)
	var providerStatus atomic.Int32
	providerStatus.Store(200)
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer isolated-account-token" {
			w.WriteHeader(401)
			return
		}
		if providerStatus.Load() != 200 {
			w.WriteHeader(int(providerStatus.Load()))
			return
		}
		write(w, 200, map[string]string{"id": subject})
	}))
	defer auth.Close()
	handler := New(store, Config{AuthURL: auth.URL, AuthKey: "isolated-fixture"}).Handler()
	send := func(token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/api/v1/account?subject="+other, nil)
		r.Header.Set("Authorization", token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	for _, token := range []string{"", "Bearer forged"} {
		if w := send(token); w.Code != 401 {
			t.Fatal("invalid identity accepted", w.Code)
		}
	}
	check := func(expected bool) {
		t.Helper()
		w := send("Bearer isolated-account-token")
		var result map[string]bool
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || w.Code != 200 || len(result) != 1 || result["canReview"] != expected {
			t.Fatal("wrong capability", w.Code, w.Body.String(), err)
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("private response cacheable")
		}
	}
	if _, err = admin.Exec(ctx, "INSERT INTO app.reviewers VALUES($1)", other); err != nil {
		t.Fatal(err)
	}
	check(false) // Another subject's membership and a query parameter grant nothing.
	if _, err = admin.Exec(ctx, "INSERT INTO app.reviewers VALUES($1)", subject); err != nil {
		t.Fatal(err)
	}
	check(true)
	if _, err = admin.Exec(ctx, "DELETE FROM app.reviewers WHERE subject=$1", subject); err != nil {
		t.Fatal(err)
	}
	check(false) // Revocation is visible on the next request, with no role cache.
	providerStatus.Store(503)
	if w := send("Bearer isolated-account-token"); w.Code != 503 {
		t.Fatal("outage presented as sign-out", w.Code)
	}
}
