package httpapi

import (
	"net"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"
)

func TestQuotaBoundary(t *testing.T) {
	var l limits
	now := time.Date(2026, 12, 19, 23, 59, 59, 100, time.UTC)
	if secondsToMidnight(now) != "1" {
		t.Fatal("UTC reset")
	}
	for i := 0; i < 10; i++ {
		if l.allow("reportsA", 10, now) != 0 {
			t.Fatal(i)
		}
	}
	if l.allow("reportsA", 10, now) != 60 || l.allow("reportsA", 10, now.Add(59*time.Second)) != 1 || l.allow("reportsB", 10, now) != 0 || l.allow("reportsA", 10, now.Add(time.Minute)) != 0 {
		t.Fatal("quota isolation/reset")
	}
	api := New(nil, Config{})
	r := httptest.NewRequest("GET", "/api/v1/search", nil)
	r.RemoteAddr = "127.0.0.1:3123"
	a := api.clientHash(r)
	r.Header.Set("X-Forwarded-For", "203.0.113.12, 192.0.2.1")
	if api.clientHash(r) != a {
		t.Fatal("untrusted forwarding")
	}
	api.cfg.TrustProxy = true
	b := api.clientHash(r)
	r.Header.Set("X-Forwarded-For", "192.0.2.1")
	if a == b || b != api.clientHash(r) {
		t.Fatal("proxy boundary")
	}
	for i := 0; i < 11; i++ {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/api/v1/reports", nil)
		api.Handler().ServeHTTP(w, req)
		if i < 10 && w.Code != 400 || i == 10 && (w.Code != 429 || w.Header().Get("Retry-After") == "") {
			t.Fatalf("request %d, code %d", i, w.Code)
		}
	}
}

func TestIndependentRouteLimits(t *testing.T) {
	s := New(nil, Config{})
	for _, tc := range []struct {
		method, path string
		allowed      int
	}{
		{"GET", "/api/v1/map/snapshot", 600},
		{"GET", "/api/v1/map/tiles/6/4/7.mvt", 3000},
		{"GET", "/api/v1/search", 90},
		{"POST", "/api/v1/submissions/guest", 180},
		{"POST", "/api/v1/submissions/id/photo", 30},
		{"POST", "/api/v1/reports", 10},
	} {
		r := httptest.NewRequest(tc.method, tc.path, nil)
		for i := 0; i < tc.allowed; i++ {
			if !s.guardRequest(httptest.NewRecorder(), r) {
				t.Fatalf("%s stopped at %d", tc.path, i)
			}
		}
		w := httptest.NewRecorder()
		if s.guardRequest(w, r) || w.Code != 429 || w.Header().Get("Retry-After") == "" {
			t.Fatalf("no retry for %s", tc.path)
		}
		r.RemoteAddr = "192.0.2.9:1234"
		if !s.guardRequest(httptest.NewRecorder(), r) {
			t.Fatalf("shared bucket for %s", tc.path)
		}
	}
}

func TestEdgeVisitor(t *testing.T) {
	edges := []netip.Prefix{netip.MustParsePrefix("192.0.2.0/24"), netip.MustParsePrefix("2001:db8::/32")}
	for _, c := range []struct{ peer, header, want string }{
		{"192.0.2.3", "203.0.113.1", "203.0.113.1"},
		{"2001:db8::1", "203.0.113.2", "203.0.113.2"},
		{"198.51.100.1", "203.0.113.2", "198.51.100.1"},
		{"192.0.2.1", "bad", "192.0.2.1"},
		{"192.0.2.1", "", "192.0.2.1"},
	} {
		if got := visitorIP(net.ParseIP(c.peer), c.header, edges).String(); got != c.want {
			t.Fatal(c, got)
		}
	}
}
