package httpapi

import (
	"encoding/json"
	"errors"
	"icaan/api/lib/services"
	"net/http"
	"time"
)

func (s *Server) organizations(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		fail(w, 401, "unauthorized", "Sign in to manage organizations")
		return
	}
	if r.Method == "GET" {
		orgs, err := s.store.ListOrganizations(r.Context(), subject)
		if err != nil {
			internal(w, err)
			return
		}
		write(w, 200, orgs)
		return
	}
	var body services.OrgRegistrationInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		fail(w, 400, "invalid_organization", "Provide a valid organization registration (name 2–120 characters)")
		return
	}
	org, err := s.store.RegisterOrganization(r.Context(), subject, body)
	if err != nil {
		if err.Error() == "invalid organization name" {
			fail(w, 400, "invalid_organization", "Organization name must be 2–120 characters")
			return
		}
		internal(w, err)
		return
	}
	if s.cfg.AutoApproveOrgs && org.Status == "pending" {
		if err := s.store.AutoApproveOrganization(r.Context(), org.ID); err == nil {
			org.Status = "approved"
		}
	}
	write(w, 201, org)
}

func (s *Server) createOrgDevice(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		fail(w, 401, "unauthorized", "Sign in to manage organization devices")
		return
	}
	var body struct {
		Label string `json:"label"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		fail(w, 400, "invalid_device", "Provide a valid device label")
		return
	}
	created, err := s.store.CreateOrgDevice(r.Context(), subject, r.PathValue("id"), body.Label)
	if errors.Is(err, services.ErrForbidden) {
		fail(w, 403, "forbidden", "Organization owner or editor access required")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 201, created)
}

func (s *Server) revokeOrgDevice(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		fail(w, 401, "unauthorized", "Sign in to manage organization devices")
		return
	}
	changed, err := s.store.RevokeOrgDevice(r.Context(), subject, r.PathValue("id"), r.PathValue("deviceId"))
	if errors.Is(err, services.ErrForbidden) {
		fail(w, 403, "forbidden", "Organization owner or editor access required")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 200, map[string]bool{"revoked": changed})
}

func (s *Server) createOrgHandoffKey(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		fail(w, 401, "unauthorized", "Sign in to manage handoff keys")
		return
	}
	var body struct {
		Label string `json:"label"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		fail(w, 400, "invalid_key", "Provide a valid handoff key label")
		return
	}
	created, err := s.store.CreateOrgHandoffKey(r.Context(), subject, r.PathValue("id"), body.Label)
	if errors.Is(err, services.ErrForbidden) {
		fail(w, 403, "forbidden", "Organization owner or editor access required")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 201, created)
}

func (s *Server) revokeOrgHandoffKey(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		fail(w, 401, "unauthorized", "Sign in to manage handoff keys")
		return
	}
	changed, err := s.store.RevokeOrgHandoffKey(r.Context(), subject, r.PathValue("id"), r.PathValue("kid"))
	if errors.Is(err, services.ErrForbidden) {
		fail(w, 403, "forbidden", "Organization owner or editor access required")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 200, map[string]bool{"revoked": changed})
}

func (s *Server) decryptHandoff(w http.ResponseWriter, r *http.Request) {
	var req services.HandoffDecryptRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 192*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		fail(w, 400, "invalid_handoff", "Invalid handoff request body")
		return
	}
	data, err := s.store.DecryptHandoff(r.Context(), req)
	if errors.Is(err, services.ErrUnknownHandoffKey) {
		fail(w, 401, "unknown_kid", "Unknown or revoked handoff key")
		return
	}
	if errors.Is(err, services.ErrHandoffDecrypt) {
		fail(w, 401, "decryption_failed", "Could not decrypt handoff payload")
		return
	}
	if errors.Is(err, services.ErrInvalidHandoff) {
		fail(w, 400, "invalid_handoff", "Invalid handoff values or records")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 200, map[string]any{"ok": true, "data": data})
}

func (s *Server) guestSubmission(w http.ResponseWriter, r *http.Request) {
	var input services.GuestSubmissionInput
	raw, readErr := readInput(http.MaxBytesReader(w, r.Body, 8192))
	_, fieldErr := inputObject(raw, guestInputFields)
	if readErr != nil || fieldErr != nil || decodeInputModel(raw, &input) != nil || !input.Valid(time.Now()) {
		fail(w, 400, "invalid_submission", "Check the place, coordinates, measurement values and observation time (within the upload window)")
		return
	}
	res, err := s.store.SubmitGuest(r.Context(), s.clientHash(r), photoKey(r), input, s.cfg.AutoApproveSubmissions)
	if errors.Is(err, services.ErrWindow) {
		fail(w, 400, "invalid_time", services.ErrWindow.Error())
		return
	}
	if errors.Is(err, services.ErrForbidden) {
		w.Header().Set("Retry-After", secondsToMidnight(time.Now()))
		fail(w, 429, "limited", "Daily guest submission limit reached. Sign in to submit more readings.")
		return
	}
	if errors.Is(err, services.ErrConflict) {
		fail(w, 409, "conflict", "This submission ID was already used for different data")
		return
	}
	if errors.Is(err, services.ErrInvalidSelection) {
		fail(w, 400, "invalid_location", "This location changed or is unavailable. Select it again on the map.")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 200, res)
}

func (s *Server) sensorSetup(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		fail(w, 401, "unauthorized", "Sign in to manage sensors")
		return
	}
	var change *services.SensorAssignment
	if r.Method == "POST" {
		raw, e := readInput(http.MaxBytesReader(w, r.Body, 4096))
		_, fieldErr := inputObject(raw, sensorAssignmentFields)
		change = &services.SensorAssignment{}
		if e != nil || fieldErr != nil || decodeInputModel(raw, change) != nil || !change.Valid() {
			fail(w, 400, "invalid_assignment", "Choose an existing venue or enter a name and valid coordinates")
			return
		}
	}
	data, err := s.store.SensorSetup(r.Context(), subject, r.PathValue("id"), r.PathValue("deviceId"), change)
	switch {
	case errors.Is(err, services.ErrForbidden):
		fail(w, 403, "forbidden", "An approved organization owner, active device and authorized public venue are required")
	case errors.Is(err, services.ErrConflict):
		fail(w, 409, "assignment_conflict", "Refresh the device and choose a time after its last reading, within the upload window and not in the future")
	case errors.Is(err, services.ErrInvalidSelection):
		fail(w, 400, "invalid_assignment", "Check the venue and coordinates")
	case err != nil:
		internal(w, err)
	default:
		write(w, 200, data)
	}
}
