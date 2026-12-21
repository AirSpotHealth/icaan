package httpapi

import (
	"encoding/json"
	"icaan/api/lib/services"
	"net/http"
	"strings"
)

func (s *Server) contribute(w http.ResponseWriter, r *http.Request) {
	key, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Organization ")
	if !ok || len(key) != 64 {
		fail(w, 401, "unauthorized", "Organization key required")
		return
	}
	select {
	case s.uploads <- struct{}{}:
		defer func() { <-s.uploads }()
	default:
		w.Header().Set("Retry-After", "2")
		fail(w, 429, "busy", "Retry later")
		return
	}
	raw, err := readInput(http.MaxBytesReader(w, r.Body, 1<<20))
	var records []json.RawMessage
	if err != nil || json.Unmarshal(raw, &records) != nil || len(records) == 0 || len(records) > 100 {
		fail(w, 400, "invalid_batch", "Expected 1–100 readings")
		return
	}
	items := make([]services.Contribution, len(records))
	seen := map[string]bool{}
	for i, b := range records {
		_, err = inputObject(b, contributionFields)
		if err != nil || decodeInputModel(b, &items[i]) != nil || !items[i].Valid() || seen[items[i].ID] {
			fail(w, 422, "invalid_reading", "Check fields, units and identifiers")
			return
		}
		seen[items[i].ID] = true
	}
	results, err := s.store.Contribute(r.Context(), key, items)
	if err == services.ErrForbidden {
		fail(w, 403, "forbidden", "Key or source not authorized")
		return
	}
	if err != nil {
		fail(w, 503, "unavailable", "Could not commit readings")
		return
	}
	write(w, 200, results)
}
