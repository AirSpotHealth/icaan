package httpapi

import (
	"encoding/json"
	"errors"
	"icaan/api/lib/services"
	"io"
	"net/http"
	"strings"
)

func (s *Server) approve(w http.ResponseWriter, r *http.Request) {
	if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
		fail(w, 401, "unauthorized", "An organisation owner account is required")
		return
	}
	var body services.Approval
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(&body); err != nil {
		fail(w, 400, "invalid_json", "Invalid approval")
		return
	}
	var extra any
	if d.Decode(&extra) != io.EOF || !services.UUID(body.DeviceID) || !services.UUID(r.PathValue("id")) || body.ObservedAt.IsZero() {
		fail(w, 422, "invalid_approval", "Device, event and observation time required")
		return
	}
	p, err := s.principal(r, body.DeviceID)
	if err != nil {
		fail(w, 401, "unauthorized", "Valid account required")
		return
	}
	out, err := s.store.Approve(r.Context(), p, r.PathValue("id"), body.ObservedAt)
	if errors.Is(err, services.ErrForbidden) {
		fail(w, 403, "forbidden", "Owner permission and an eligible measurement required")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 200, out)
}
