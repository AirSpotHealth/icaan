package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"icaan/api/lib/services"
	"io"
	"net/http"
	"strings"
	"time"
)

type verifiedKey struct{}
type verifiedAccount struct {
	Username, Email, Provider, Family, Session, Subject string
	Login                                               int64
}

func (u verifiedAccount) public(controls services.AccountControls) map[string]any {
	return map[string]any{"sessions": controls.Sessions, "credit": controls.Credit, "provider": u.Provider, "email": u.Email}
}

// An inconclusive response must not silently reactivate a pending deletion.
func (s *Server) cognitoAction(ctx context.Context, operation string, body map[string]string) int {
	data, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, "POST", cognitoEndpoint, bytes.NewReader(data))
	if err != nil {
		return 503
	}
	req.Header.Set("Content-Type", "application/x-amz-json-1.1")
	req.Header.Set("X-Amz-Target", "AWSCognitoIdentityProviderService."+operation)
	client := http.Client{Timeout: 6 * time.Second, Transport: s.cognitoTransport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return 503
	}
	defer res.Body.Close()
	if res.StatusCode == 200 {
		return 200
	}
	var failure struct {
		Type string `json:"__type"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&failure)
	if res.StatusCode == 429 || strings.Contains(failure.Type, "TooMany") || strings.Contains(failure.Type, "LimitExceeded") {
		return 429
	}
	if res.StatusCode == 400 {
		return 400
	}
	return 503
}
func (s *Server) settings(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		if errors.Is(err, errIdentityUnavailable) {
			fail(w, 503, "unavailable", "Sign-in temporarily unavailable")
			return
		}
		fail(w, 401, "unauthorized", "Sign in again to manage this account")
		return
	}
	u, ok := r.Context().Value(verifiedKey{}).(verifiedAccount)
	if !ok || u.Subject != subject {
		fail(w, 403, "forbidden", "Verified provider required")
		return
	}
	var body struct {
		Action       string `json:"action"`
		ID           string `json:"id"`
		Code         string `json:"code"`
		Password     string `json:"password"`
		Confirmation string `json:"confirmation"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if dec.Decode(&body) != nil || dec.Decode(&struct{}{}) != io.EOF {
		fail(w, 400, "invalid", "Invalid account request")
		return
	}
	ctx := r.Context()
	op, target, message := "", "", "Saved."
	switch body.Action {
	case "credit":
		if body.ID == "on" || body.ID == "off" {
			op = body.ID
		}
	case "revoke":
		if services.UUID(body.ID) && body.ID != u.Session {
			op, target, message = "revoke", body.ID, "Session signed out of iCAAN."
		}
	case "logout":
		op = "logout"
	case "reset", "confirm":
		if u.Provider == "Google" || u.Username == "" {
			fail(w, 409, "external", "Use your sign-in provider to manage your password.")
			return
		}
		if !s.guard("account-"+body.Action+subject, 4, w) {
			return
		}
		payload := map[string]string{"ClientId": s.cfg.CognitoClient, "Username": u.Username}
		method := "ForgotPassword"
		if body.Action == "confirm" {
			if len(body.Code) < 1 || len(body.Code) > 128 || len(body.Password) < 8 || len(body.Password) > 256 {
				fail(w, 400, "invalid", "Check the code and new password.")
				return
			}
			method = "ConfirmForgotPassword"
			payload["ConfirmationCode"] = body.Code
			payload["Password"] = body.Password
		}
		status := s.cognitoAction(ctx, method, payload)
		if status != 200 {
			fail(w, status, "reset_failed", "Password reset failed. Check the code and password policy or request a new code.")
			return
		}
		if body.Action == "reset" {
			write(w, 200, map[string]string{"message": "Check your email for a reset code."})
			return
		}
		op = "reset"
	case "delete":
		if body.Confirmation != "DELETE" {
			fail(w, 400, "invalid", "Type DELETE to confirm.")
			return
		}
		if age := time.Now().Unix() - u.Login; age > 600 || age < -60 {
			fail(w, 403, "recent_login", "Sign out and sign back in within ten minutes before deleting your account.")
			return
		}
		if !s.guard("delete"+subject, 2, w) {
			return
		}
		op = "prepare"
	}
	if op == "" {
		fail(w, 400, "invalid", "Invalid account action")
		return
	}
	// Complete cleanup even if a browser disconnects after an irreversible operation.
	durable, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	if op == "reset" {
		ctx = durable
	}
	result, err := s.store.AccountAction(ctx, subject, u.Session, op, target)
	if errors.Is(err, services.ErrForbidden) {
		fail(w, 403, "forbidden", "Session unavailable")
		return
	}
	if err != nil {
		fail(w, 503, "unavailable", "Account settings unavailable.")
		return
	}
	if result.Blocked != "" {
		reason := map[string]string{"owner": "Transfer ownership of each organization to another owner first.", "reviewer": "Another reviewer must be assigned first.", "profile": "Save a username before enabling credit."}
		fail(w, 409, result.Blocked, reason[result.Blocked])
		return
	}
	if op == "prepare" {
		status := s.cognitoAction(durable, "DeleteUser", map[string]string{"AccessToken": strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")})
		if status != 200 {
			if status == 400 || status == 429 {
				if _, err = s.store.AccountAction(durable, subject, u.Session, "cancel", ""); err == nil {
					fail(w, status, "delete_failed", "The identity provider declined deletion. Sign in again and retry.")
					return
				}
			}
			fail(w, 503, "pending", "Deletion requires verification. Account access is locked.")
			return
		}
		if _, err = s.store.AccountAction(durable, subject, u.Session, "finish", ""); err != nil {
			fail(w, 503, "pending", "Account access is locked. Cleanup requires verification.")
			return
		}
	}
	if op == "prepare" || op == "reset" || op == "logout" {
		write(w, 200, map[string]bool{"signedOut": true})
		return
	}
	write(w, 200, map[string]any{"identity": u.public(result), "message": message})
}
