package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	_ "golang.org/x/image/webp"
	"icaan/api/lib/services"
	"image"
	"image/jpeg"
	_ "image/png"
	"io"
	"net/http"
)

func (s *Server) profile(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		fail(w, 401, "unauthorized", "Sign in to manage your profile")
		return
	}
	if r.Method == "GET" {
		p, err := s.store.GetProfile(r.Context(), subject)
		if err != nil {
			internal(w, err)
			return
		}
		result := map[string]any{"profile": p}
		if user, ok := r.Context().Value(verifiedKey{}).(verifiedAccount); ok {
			controls, err := s.store.AccountAction(r.Context(), subject, user.Session, "list", "")
			if err != nil {
				fail(w, 503, "unavailable", "Session unavailable")
				return
			}
			result["identity"] = user.public(controls)
		}
		write(w, 200, result)
		return
	}
	var body struct {
		Username    string `json:"username"`
		DisplayName string `json:"displayName"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		fail(w, 400, "invalid_profile", "Provide a valid username (2–40 letters, numbers, ., _, -)")
		return
	}
	p, err := s.store.UpsertProfile(r.Context(), subject, body.Username, body.DisplayName)
	if errors.Is(err, services.ErrUsernameTaken) {
		fail(w, 409, "username_taken", "That username is already taken. Try another.")
		return
	}
	if errors.Is(err, services.ErrInvalidHandoff) {
		fail(w, 400, "invalid_profile", "Username must be 2–40 characters (letters, numbers, ., _, -)")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 200, map[string]any{"profile": p})
}

func (s *Server) reviewOrganizations(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		fail(w, 401, "unauthorized", "Reviewer sign-in required")
		return
	}
	if r.Method == "GET" {
		items, err := s.store.PendingOrganizations(r.Context(), subject)
		if errors.Is(err, services.ErrForbidden) {
			fail(w, 403, "forbidden", "Reviewer access required")
			return
		}
		if err != nil {
			internal(w, err)
			return
		}
		write(w, 200, items)
		return
	}
	var body struct {
		OrgID    string `json:"orgId"`
		Decision string `json:"decision"`
		Note     string `json:"note"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		fail(w, 400, "invalid_decision", "Provide orgId and decision (approved or rejected)")
		return
	}
	changed, err := s.store.ReviewOrganization(r.Context(), subject, body.OrgID, body.Decision, body.Note)
	if errors.Is(err, services.ErrForbidden) {
		fail(w, 403, "forbidden", "Reviewer access required")
		return
	}
	if errors.Is(err, services.ErrInvalidHandoff) {
		fail(w, 400, "invalid_decision", "Decision must be approved or rejected")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 200, map[string]bool{"updated": changed})
}

func (s *Server) attachSubmissionPhoto(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		if r.Header.Get("Authorization") != "" || photoKey(r) == "" {
			fail(w, 401, "unauthorized", "A valid account or guest photo key is required")
			return
		}
		subject = services.AnonymousSubject
	}
	ct := r.Header.Get("Content-Type")
	if ct != "image/jpeg" && ct != "image/png" && ct != "image/webp" {
		fail(w, 400, "invalid_photo", "Photo must be JPEG, PNG or WebP")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 524288))
	if err != nil || len(data) == 0 {
		fail(w, 400, "invalid_photo", "Photo must be non-empty and at most 512 KB")
		return
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || "image/"+format != ct || config.Width < 1 || config.Height < 1 || config.Width > 2048 || config.Height > 2048 {
		fail(w, 400, "invalid_photo", "Use a valid monitor photo up to 2048 pixels per side")
		return
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		fail(w, 400, "invalid_photo", "Photo could not be decoded")
		return
	}
	var clean bytes.Buffer
	if err = jpeg.Encode(&clean, img, &jpeg.Options{Quality: 82}); err != nil || clean.Len() > 524288 {
		fail(w, 400, "invalid_photo", "Choose a smaller photo")
		return
	}
	photoID, err := s.store.AttachSubmissionPhoto(r.Context(), subject, r.PathValue("id"), "image/jpeg", photoKey(r), clean.Bytes())
	if errors.Is(err, services.ErrConflict) {
		fail(w, 409, "conflict", "This reading already has a photo")
		return
	}
	if errors.Is(err, services.ErrNotFound) {
		fail(w, 404, "not_found", "Submission not found")
		return
	}
	if errors.Is(err, services.ErrInvalidHandoff) {
		fail(w, 400, "invalid_photo", "Invalid photo or submission ID")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	write(w, 201, map[string]string{"photoId": photoID})
}

func (s *Server) getSubmissionPhoto(w http.ResponseWriter, r *http.Request) {
	subject, err := s.subject(r)
	if err != nil {
		fail(w, 401, "unauthorized", "Sign in to view submission photos")
		return
	}
	ct, data, err := s.store.GetSubmissionPhoto(r.Context(), subject, r.PathValue("id"))
	if errors.Is(err, services.ErrNotFound) {
		fail(w, 404, "not_found", "Photo not found")
		return
	}
	if errors.Is(err, services.ErrForbidden) {
		fail(w, 403, "forbidden", "Access denied")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "private, no-store")
	w.WriteHeader(200)
	_, _ = w.Write(data)
}
