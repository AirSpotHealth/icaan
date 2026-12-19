package httpapi

import (
	"errors"
	"net/http"
)

func (s *Server) account(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		if errors.Is(err, errIdentityUnavailable) {
			fail(w, 503, "unavailable", "Account access is temporarily unavailable")
			return
		}
		fail(w, 401, "unauthorized", "Sign in to access your account")
		return
	}
	status, err := s.store.Account(r.Context(), subject)
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 200, status)
}
