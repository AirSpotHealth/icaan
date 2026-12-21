package httpapi

import (
	"errors"
	"icaan/api/lib/services"
	"net/http"
	"strconv"
	"time"
)

func (s *Server) submissions(w http.ResponseWriter, r *http.Request) {
	subject, e := s.subject(r)
	if e != nil {
		fail(w, 401, "unauthorized", "Sign in to access your readings")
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
		rows, next, err := s.store.SubmissionPage(r.Context(), subject, r.URL.Query().Get("cursor"), limit)
		if errors.Is(err, services.ErrInvalidCursor) {
			fail(w, 400, "invalid_cursor", "This reading page is invalid. Return to your latest readings.")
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
	var input *services.Submission
	if r.Method == "POST" {
		input, e = decodeSubmission(http.MaxBytesReader(w, r.Body, 8192))
		if e != nil || !input.Valid(time.Now()) {
			fail(w, 400, "invalid_submission", "Check the place, coordinates, measurement values, instrument and observation time (within the upload window)")
			return
		}
	}
	out, e := s.store.SaveSubmission(r.Context(), subject, input, s.cfg.AutoApproveSubmissions)
	if errors.Is(e, services.ErrWindow) {
		fail(w, 400, "invalid_time", services.ErrWindow.Error())
		return
	}
	if errors.Is(e, services.ErrInvalidRevision) {
		fail(w, 400, "invalid_revision", "Only your declined readings can be revised. Refresh your readings and try again.")
		return
	}
	if errors.Is(e, services.ErrAlreadyRevised) {
		fail(w, 409, "already_revised", "A revision already exists. Refresh your readings to see its review status.")
		return
	}
	if errors.Is(e, services.ErrInvalidSelection) {
		fail(w, 400, "invalid_location", "This location changed or is unavailable. Select it again on the map.")
		return
	}
	if errors.Is(e, services.ErrConflict) {
		fail(w, 409, "conflict", "This submission ID was already used for different data")
		return
	}
	if errors.Is(e, services.ErrForbidden) {
		w.Header().Set("Retry-After", "86400")
		fail(w, 429, "limited", "Daily submission limit reached")
		return
	}
	if e != nil {
		internal(w, e)
		return
	}
	write(w, 200, out[0])
}
