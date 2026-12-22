package httpapi

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

type cognitoTransport func(*http.Request) (*http.Response, error)

func (f cognitoTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestCognitoChecks(t *testing.T) {
	token := "a." + base64.RawURLEncoding.EncodeToString([]byte(`{"client_id":"web","token_use":"access","exp":4102444800}`)) + ".test"
	for _, test := range []struct {
		client, sub, verified string
		code                  int
		want                  error
	}{
		{"web", "a", "true", 200, nil},
		{"web", "b", "true", 200, errInvalidIdentity},
		{"web", "a", "false", 200, errInvalidIdentity},
		{"another", "a", "true", 200, errInvalidIdentity},
		{"web", "a", "true", 400, errInvalidIdentity},
		{"web", "a", "true", 503, errIdentityUnavailable},
	} {
		transport := cognitoTransport(func(r *http.Request) (*http.Response, error) {
			if test.client != "web" || r.URL.String() != cognitoEndpoint || r.Method != "POST" || r.Header.Get("X-Amz-Target") != "AWSCognitoIdentityProviderService.GetUser" {
				t.Fatal("unexpected identity request")
			}
			return &http.Response{StatusCode: test.code, Body: io.NopCloser(strings.NewReader(fmt.Sprintf(`{"UserAttributes":[{"Name":"sub","Value":%q},{"Name":"email_verified","Value":%q}]}`, test.sub, test.verified)))}, nil
		})
		if err := validateCognito(context.Background(), token, "a", test.client, transport); err != test.want {
			t.Errorf("%+v: got %v", test, err)
		}
	}
}

func TestOnlyCognitoWhenConfigured(t *testing.T) {
	if ValidCognitoConfig("ap-southeast-2_test", "") || ValidCognitoConfig("us-east-1_test", "client") || !ValidCognitoConfig("ap-southeast-2_test", "client") {
		t.Fatal("unexpected pool configuration")
	}
	s := New(nil, Config{CognitoPool: "ap-southeast-2_test", CognitoClient: "client", AuthURL: "https://old.invalid", AuthKey: "retired"})
	for _, issuer := range []string{"https://old.invalid/auth/v1", cognitoEndpoint + "ap-southeast-2_wrong"} {
		req, _ := http.NewRequest("GET", "https://example.com", nil)
		req.Header.Set("Authorization", "Bearer "+fixtureIdentityToken(issuer, "b0000000-0000-4000-8000-000000000001"))
		if _, err := s.subject(req); err != errInvalidIdentity {
			t.Fatalf("unexpected issuer result %v", err)
		}
	}
}
