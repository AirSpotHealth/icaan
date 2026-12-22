package httpapi

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Cognito is the only production issuer.
// Never assign a local subject based on email or unverified token claims.
const cognitoEndpoint = "https://cognito-idp.ap-southeast-2.amazonaws.com/"

var poolPattern = regexp.MustCompile("^ap-southeast-2_[A-Za-z0-9]+$")
var clientPattern = regexp.MustCompile("^[a-z0-9]{1,128}$")

func ValidCognitoConfig(pool, client string) bool {
	return (pool == "" && client == "") || (poolPattern.MatchString(pool) && clientPattern.MatchString(client))
}

func (s *Server) cognitoSubject(r *http.Request, token, sub string) (string, error) {
	if !poolPattern.MatchString(s.cfg.CognitoPool) || !clientPattern.MatchString(s.cfg.CognitoClient) {
		return "", errInvalidIdentity
	}
	if err := validateCognito(r.Context(), token, sub, s.cfg.CognitoClient, http.DefaultTransport); err != nil {
		return "", err
	}
	canonical, err := s.store.ResolveCognitoIdentity(r.Context(), cognitoEndpoint+s.cfg.CognitoPool, sub)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", errInvalidIdentity
	}
	if err != nil {
		return "", errIdentityUnavailable
	}
	return canonical, nil
}

func validateCognito(ctx context.Context, token, sub, clientID string, transport http.RoundTripper) error {
	// The caller has checked the exact issuer and subject format with identityHint.
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return errInvalidIdentity
	}
	data, err := base64.RawURLEncoding.DecodeString(parts[1])
	var claims struct {
		Client string `json:"client_id"`
		Use    string `json:"token_use"`
		Exp    int64  `json:"exp"`
	}
	if err != nil || json.Unmarshal(data, &claims) != nil || claims.Client != clientID || claims.Use != "access" || claims.Exp <= time.Now().Unix() {
		return errInvalidIdentity
	}
	// Cognito GetUser validates the complete bearer token, including revocation.
	body, _ := json.Marshal(map[string]string{"AccessToken": token})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cognitoEndpoint, bytes.NewReader(body))
	if err != nil {
		return errIdentityUnavailable
	}
	req.Header.Set("Content-Type", "application/x-amz-json-1.1")
	req.Header.Set("X-Amz-Target", "AWSCognitoIdentityProviderService.GetUser")
	client := http.Client{Transport: transport, Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return errIdentityUnavailable
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 500 || resp.StatusCode == 429 || strings.Contains(resp.Header.Get("x-amzn-errortype"), "TooManyRequests") {
		return errIdentityUnavailable
	}
	if resp.StatusCode != 200 {
		return errInvalidIdentity
	}
	var user struct {
		UserAttributes []struct{ Name, Value string }
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(&user) != nil {
		return errInvalidIdentity
	}
	matched, verified := false, false
	for _, a := range user.UserAttributes {
		switch a.Name {
		case "sub":
			matched = a.Value == sub
		case "email_verified":
			verified = a.Value == "true"
		}
	}
	if !matched || !verified {
		return errInvalidIdentity
	}
	return nil
}
