package httpapi

import (
	"encoding/json"
	"errors"
	"icaan/api/lib/services"
	"io"
	"net/http"
	"strconv"
	"strings"
)

func (s *Server) review(w http.ResponseWriter, r *http.Request) {
	subject, e := s.subject(r)
	if e != nil {
		fail(w, 401, "unauthorized", "Sign in to review readings")
		return
	}
	if r.Method == "GET" {
		limit := 100
		if raw := r.URL.Query().Get("limit"); raw != "" {
			limit, e = strconv.Atoi(raw)
		}
		if e != nil || limit < 1 || limit > 100 {
			fail(w, 400, "invalid_page", "Page size must be between 1 and 100")
			return
		}
		rows, next, err := s.store.ReviewPage(r.Context(), subject, r.URL.Query().Get("cursor"), limit)
		if errors.Is(err, services.ErrInvalidCursor) {
			fail(w, 400, "invalid_cursor", "This review page is invalid. Return to the oldest readings.")
			return
		}
		if errors.Is(err, services.ErrForbidden) {
			fail(w, 403, "forbidden", "An authorised reviewer is required")
			return
		}
		if err != nil {
			internal(w, err)
			return
		}
		if next != "" {
			w.Header().Set("X-Next-Cursor", next)
		}
		write(w, 200, rows)
		return
	}
	var input *services.ReviewDecision
	if r.Method == "POST" {
		input = &services.ReviewDecision{}
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
		d.DisallowUnknownFields()
		if d.Decode(input) != nil || d.Decode(&struct{}{}) != io.EOF || (input.MatchChoice != "" && input.MatchChoice != "new" && !services.UUID(input.MatchChoice)) || !services.UUID(input.Subject) || !services.UUID(input.ID) || (input.Decision != "published" && input.Decision != "rejected") || len(input.Note) > 1000 || (input.Decision == "rejected" && strings.TrimSpace(input.Note) == "") {
			fail(w, 400, "invalid_decision", "Choose a decision and give a reason when declining")
			return
		}
	}
	out, e := s.store.Review(r.Context(), subject, input)
	if errors.Is(e, services.ErrForbidden) {
		fail(w, 403, "forbidden", "An authorised independent reviewer is required")
		return
	}
	if errors.Is(e, services.ErrConflict) {
		fail(w, 409, "conflict", "The reading or venue choices changed. Refresh the queue.")
		return
	}
	if e != nil {
		internal(w, e)
		return
	}
	write(w, 200, out)
}
