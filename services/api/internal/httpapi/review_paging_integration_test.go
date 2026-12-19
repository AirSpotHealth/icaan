package httpapi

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

func TestReviewPagingHTTP(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated DB required")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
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
	owner, reviewer := newID(), newID()
	defer admin.Exec(ctx, "DELETE FROM app.submissions WHERE subject=$1", owner)
	defer admin.Exec(ctx, "DELETE FROM app.reviewers WHERE subject=$1", reviewer)
	if _, err = admin.Exec(ctx, "INSERT INTO app.reviewers VALUES($1)", reviewer); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if _, err = admin.Exec(ctx, `INSERT INTO app.submissions(id,subject,name,address,latitude,longitude,co2,observed_at,instrument,created_at) VALUES($1,$2,'Isolated HTTP page fixture','',0,0,820,now(),'',$3)`, newID(), owner, time.Date(2025, 1, 1, 0, 0, 0, i*1000, time.UTC)); err != nil {
			t.Fatal(err)
		}
	}
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Header.Get("Authorization") {
		case "Bearer isolated-reviewer":
			write(w, 200, map[string]string{"id": reviewer})
		case "Bearer isolated-contributor":
			write(w, 200, map[string]string{"id": owner})
		default:
			w.WriteHeader(401)
		}
	}))
	defer auth.Close()
	h := New(store, Config{AuthURL: auth.URL, AuthKey: "isolated-fixture", Origin: "http://localhost:3000"}).Handler()
	send := func(query, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/api/v1/review"+query, nil)
		r.Header.Set("Authorization", token)
		r.Header.Set("Origin", "http://localhost:3000")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	for _, q := range []string{"?limit=0", "?limit=101", "?limit=no", "?cursor=invalid!"} {
		if w := send(q, "Bearer isolated-reviewer"); w.Code != 400 {
			t.Fatal("invalid query", q, w.Code)
		}
	}
	for _, token := range []string{"", "Bearer forged"} {
		if w := send("?limit=1", token); w.Code != 401 {
			t.Fatal("unauthenticated read", w.Code)
		}
	}
	first := send("?limit=1", "Bearer isolated-reviewer")
	var rows []services.ReviewItem
	if err = json.Unmarshal(first.Body.Bytes(), &rows); err != nil || first.Code != 200 || len(rows) != 1 || rows[0].Subject != owner {
		t.Fatal("first page", first.Code, err)
	}
	id := rows[0].ID
	cursor := first.Header().Get("X-Next-Cursor")
	if cursor == "" || first.Header().Get("Cache-Control") != "no-store" || first.Header().Get("Access-Control-Expose-Headers") != "X-Next-Cursor, Retry-After" {
		t.Fatal("private paging headers", first.Header())
	}
	next := send("?limit=1&cursor="+cursor, "Bearer isolated-reviewer")
	if err = json.Unmarshal(next.Body.Bytes(), &rows); err != nil || next.Code != 200 || len(rows) != 1 || rows[0].ID == id || rows[0].Subject != owner {
		t.Fatal("second page", next.Code, err)
	}
	if w := send("?limit=1&cursor="+cursor, "Bearer isolated-contributor"); w.Code != 403 {
		t.Fatal("cursor granted permission", w.Code)
	}
	if _, err = admin.Exec(ctx, "DELETE FROM app.reviewers WHERE subject=$1", reviewer); err != nil {
		t.Fatal(err)
	}
	if w := send("?limit=1&cursor="+cursor, "Bearer isolated-reviewer"); w.Code != 403 {
		t.Fatal("revoked reviewer", w.Code)
	}
}
