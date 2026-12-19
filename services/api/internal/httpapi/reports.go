package httpapi

import (
	"errors"
	"icaan/api/lib/services"
	"net/http"
)

func (s *Server) reportReading(w http.ResponseWriter, r *http.Request) {
	var body services.ReportInput
	raw, err := readInput(http.MaxBytesReader(w, r.Body, 1024))
	_, invalid := inputObject(raw, reportInputFields)
	if err != nil || invalid != nil || decodeInputModel(raw, &body) != nil || !services.UUID(body.VenueID) || body.Revision < 1 {
		fail(w, 400, "invalid_report", "Choose a public reading and reason")
		return
	}
	switch body.Reason {
	case "value", "location", "time", "duplicate", "privacy":
	default:
		fail(w, 400, "invalid_reason", "Choose a report reason")
		return
	}
	ok, err := s.store.ReportReading(r.Context(), body)
	if err != nil {
		internal(w, err)
		return
	}
	if !ok {
		fail(w, 409, "changed", "This reading changed. Refresh the location before reporting it.")
		return
	}
	write(w, 200, map[string]bool{"received": true})
}
func (s *Server) reviewReports(w http.ResponseWriter, r *http.Request) {
	sub, err := s.subject(r)
	if err != nil {
		fail(w, 401, "unauthorized", "Sign in to review reports")
		return
	}
	var body struct {
		ID string `json:"id"`
	}
	if r.Method == "POST" {
		raw, e := readInput(http.MaxBytesReader(w, r.Body, 512))
		_, invalid := inputObject(raw, checkReportFields)
		if e != nil || invalid != nil || decodeInputModel(raw, &body) != nil || !services.UUID(body.ID) {
			fail(w, 400, "invalid_report", "Report ID required")
			return
		}
	}
	result, err := s.store.ReviewReports(r.Context(), sub, body.ID)
	if errors.Is(err, services.ErrForbidden) {
		fail(w, 403, "forbidden", "Reviewer access required")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 200, result)
}
