package httpapi

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestIdentityRejectsMismatchedSubjectAndRedirect(t *testing.T) {
	var leaked atomic.Int32
	untrusted := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { leaked.Add(1) }))
	defer untrusted.Close()
	var redirect atomic.Bool
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if redirect.Load() {
			http.Redirect(w, r, untrusted.URL, http.StatusFound)
			return
		}
		write(w, 200, map[string]string{"id": "a0000000-0000-4000-8000-000000000001"})
	}))
	defer provider.Close()
	s := New(nil, Config{AuthURL: provider.URL, AuthKey: "fixture", LegacyAuthURL: "https://legacy.invalid", LegacyAuthKey: "fixture"})
	r := httptest.NewRequest("GET", "/api/v1/account", nil)
	r.Header.Set("Authorization", "Bearer "+fixtureIdentityToken(provider.URL+"/auth/v1", "b0000000-0000-4000-8000-000000000001"))
	if _, err := s.subject(r); err != errInvalidIdentity {
		t.Fatal("provider subject differs from token subject but was accepted")
	}
	redirect.Store(true)
	if _, err := s.subject(r); err != errInvalidIdentity || leaked.Load() != 0 {
		t.Fatal("provider redirect followed or accepted")
	}
}
