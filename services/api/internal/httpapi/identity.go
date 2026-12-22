package httpapi

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"icaan/api/lib/services"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var errInvalidIdentity = errors.New("invalid identity")

func (s *Server) subject(r *http.Request) (string, error) {
	header := r.Header.Get("Authorization")
	if s.cfg.CognitoPool != "" || s.cfg.CognitoClient != "" {
		token, ok := strings.CutPrefix(header, "Bearer ")
		issuer, sub, err := identityHint(token)
		if !ok || err != nil || issuer != cognitoEndpoint+s.cfg.CognitoPool {
			return "", errInvalidIdentity
		}
		return s.cognitoSubject(r, token, sub)
	}
	// Only isolated test servers inject a fixture provider. The executable
	// never reads historical provider URLs or API keys.
	if !strings.HasPrefix(header, "Bearer ") || s.cfg.AuthURL == "" || s.cfg.AuthKey == "" {
		return "", errInvalidIdentity
	}
	origin, key := s.cfg.AuthURL, s.cfg.AuthKey
	issuer, claimedSubject := "", ""
	legacy := false
	if s.cfg.LegacyAuthURL != "" {
		// Unverified claims select an explicitly trusted origin only. They never
		// authenticate a request or supply the subject used for authorisation.
		var err error
		issuer, claimedSubject, err = identityHint(strings.TrimPrefix(header, "Bearer "))
		if err != nil {
			return "", err
		}
		switch issuer {
		case s.cfg.AuthURL + "/auth/v1":
		case s.cfg.LegacyAuthURL + "/auth/v1":
			if s.cfg.LegacyAuthKey == "" {
				return "", errInvalidIdentity
			}
			origin, key, legacy = s.cfg.LegacyAuthURL, s.cfg.LegacyAuthKey, true
		default:
			return "", errInvalidIdentity
		}
	}
	// The selected provider validates the signature, expiry and current user.
	req, err := http.NewRequestWithContext(r.Context(), "GET", origin+"/auth/v1/user", nil)
	if err != nil {
		return "", errIdentityUnavailable
	}
	req.Header.Set("Authorization", header)
	req.Header.Set("apikey", key)
	client := http.Client{Timeout: 4 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return "", errIdentityUnavailable
	}
	defer resp.Body.Close()
	if resp.StatusCode == 429 || resp.StatusCode >= 500 {
		return "", errIdentityUnavailable
	}
	if resp.StatusCode != 200 {
		return "", errInvalidIdentity
	}
	var user struct {
		ID string `json:"id"`
	}
	if err = json.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(&user); err != nil || !services.UUID(user.ID) || (claimedSubject != "" && user.ID != claimedSubject) {
		return "", errInvalidIdentity
	}
	if !legacy {
		return user.ID, nil
	}
	canonical, err := s.store.ResolveLegacyIdentity(r.Context(), issuer, user.ID, s.cfg.AuthURL+"/auth/v1")
	if errors.Is(err, pgx.ErrNoRows) {
		return "", errInvalidIdentity
	}
	if err != nil {
		return "", errIdentityUnavailable
	}
	return canonical, nil
}

func identityHint(token string) (string, string, error) {
	parts := strings.Split(token, ".")
	if len(token) > 16384 || len(parts) != 3 || parts[0] == "" || parts[2] == "" {
		return "", "", errInvalidIdentity
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", "", errInvalidIdentity
	}
	var claims struct {
		Issuer  string `json:"iss"`
		Subject string `json:"sub"`
	}
	if json.Unmarshal(payload, &claims) != nil || claims.Issuer == "" || !services.UUID(claims.Subject) {
		return "", "", errInvalidIdentity
	}
	return claims.Issuer, claims.Subject, nil
}
