package services

import (
	"context"
	"errors"
	"net/url"
)

// Only operator-configured origins may receive bearer credentials. There is no
// discovery, redirect following or URL derived from an unverified JWT issuer.
func ValidateIdentityProviders(primary, primaryKey, legacy, legacyKey string) error {
	for _, provider := range [][2]string{{primary, primaryKey}, {legacy, legacyKey}} {
		if provider[0] == "" && provider[1] == "" {
			continue
		}
		u, err := url.Parse(provider[0])
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || provider[1] == "" {
			return errors.New("identity providers require an HTTPS origin without path/query and a corresponding key")
		}
	}
	if legacy != "" && (primary == "" || legacy == primary) {
		return errors.New("legacy identity requires a distinct primary provider")
	}
	return nil
}

// ResolveLegacyIdentity runs only after the source provider has authenticated
// the token. No email linking or automatic membership/reviewer grants occur.
func (s *Store) ResolveLegacyIdentity(ctx context.Context, issuer, subject, targetIssuer string) (string, error) {
	var canonical string
	err := s.Pool.QueryRow(ctx, "SELECT subject FROM app.resolve_legacy_identity($1,$2,$3)", issuer, subject, targetIssuer).Scan(&canonical)
	return canonical, err
}

// ResolveCognitoIdentity never looks up users by email.
func (s *Store) ResolveCognitoIdentity(ctx context.Context, issuer, subject string) (string, error) {
	var canonical string
	err := s.Pool.QueryRow(ctx, "SELECT id FROM app.cognito_subject($1,$2) AS id WHERE id IS NOT NULL", issuer, subject).Scan(&canonical)
	return canonical, err
}
