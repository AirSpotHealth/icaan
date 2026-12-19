package services

import (
	"context"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestSearchCombinesPlacesAndAddressesAndAccountsEachRequest(t *testing.T) {
	var calls atomic.Int64
	var credits atomic.Int64
	g := Geoapify{Key: "test-only", Allow: func(context.Context) bool { credits.Add(1); return true }, Client: &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if r.URL.Query().Get("apiKey") != "test-only" {
			t.Error("provider authentication required")
		}
		if r.URL.Query().Get("bias") != "proximity:180.000000,0.000000" {
			t.Error("antimeridian bias")
		}
		body := `{"results":[{"place_id":"address","formatted":"Example street","lon":179,"lat":0},{"place_id":"invalid","name":"Missing coordinates"}]}`
		if strings.Contains(r.URL.Path, "places") {
			if r.URL.Query().Get("name") != "Cafe" {
				t.Error("missing venue name")
			}
			body = `{"features":[{"properties":{"place_id":"cafe","name":"Cafe","lon":179,"lat":0}}]}`
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}
	out, err := g.Search(context.Background(), "Cafe", Bounds{170, -10, -170, 10})
	if err != nil || len(out) != 2 || out[0].ID != "cafe" || calls.Load() != 2 || credits.Load() != 2 {
		t.Fatalf("unexpected search %v %v calls=%d credits=%d", out, err, calls.Load(), credits.Load())
	}
}
func TestSearchQuotaAndMalformedProvider(t *testing.T) {
	g := Geoapify{Allow: func(context.Context) bool { return false }}
	out, err := g.Search(context.Background(), "Cafe", Bounds{0, 0, 1, 1})
	if err == nil || len(out) != 0 {
		t.Fatal("quota must fail closed")
	}
	g.Allow = nil
	g.Client = &http.Client{Transport: roundTrip(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"results":[{"lat":"bad"}]}`))}, nil
	})}
	if _, err = g.Search(context.Background(), "Cafe", Bounds{0, 0, 1, 1}); err == nil {
		t.Fatal("malformed provider accepted")
	}
}

func TestMapboxSearchParsesAndSortsByProximity(t *testing.T) {
	var credits atomic.Int64
	m := MapboxSearch{
		Token:   "pk.test-token",
		Referer: "https://example.test/",
		Allow:   func(context.Context) bool { credits.Add(1); return true },
		Client: &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			if r.URL.Query().Get("access_token") != "pk.test-token" {
				t.Error("access_token required")
			}
			if r.Header.Get("Referer") != "https://example.test/" {
				t.Error("referer header required")
			}
			if r.URL.Query().Get("proximity") != "151.209300,-33.868800" {
				t.Errorf("unexpected proximity: %s", r.URL.Query().Get("proximity"))
			}
			body := `{"type":"FeatureCollection","features":[` +
				`{"type":"Feature","id":"far","geometry":{"type":"Point","coordinates":[144.9631,-37.8136]},"properties":{"mapbox_id":"far","name":"Woolworths Melbourne","full_address":"123 Bourke St, Melbourne"}},` +
				`{"type":"Feature","id":"near","geometry":{"type":"Point","coordinates":[151.2080,-33.8692]},"properties":{"mapbox_id":"near","name":"Woolworths Metro","full_address":"400 George St, Sydney"}}` +
				`]}`
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
		})},
	}
	out, err := m.SearchNear(context.Background(), "Woolworths", 151.2093, -33.8688)
	if err != nil || len(out) != 2 || out[0].ID != "near" || out[0].Provider != "mapbox" || credits.Load() != 1 {
		t.Fatalf("unexpected mapbox search %v %v credits=%d", out, err, credits.Load())
	}
}
