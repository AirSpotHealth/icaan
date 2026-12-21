package services

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"strconv"
	"strings"
	"time"
)

type OrgDevice struct {
	VenueID     string    `json:"venueId,omitempty"`
	VenueName   string    `json:"venueName,omitempty"`
	ID          string    `json:"id"`
	Label       string    `json:"label"`
	Revoked     bool      `json:"revoked"`
	AutoPublish bool      `json:"autoPublish"`
	CreatedAt   time.Time `json:"createdAt"`
}

type OrgHandoffKey struct {
	Kid       string    `json:"kid"`
	Label     string    `json:"label"`
	Algorithm string    `json:"algorithm"`
	Revoked   bool      `json:"revoked"`
	CreatedAt time.Time `json:"createdAt"`
}

type OrganizationSummary struct {
	ID           string          `json:"id"`
	Name         string          `json:"name"`
	Role         string          `json:"role"`
	Category     string          `json:"category,omitempty"`
	Website      string          `json:"website,omitempty"`
	Region       string          `json:"region,omitempty"`
	ContactEmail string          `json:"contactEmail,omitempty"`
	Description  string          `json:"description,omitempty"`
	Status       string          `json:"status,omitempty"`
	ReviewNote   string          `json:"reviewNote,omitempty"`
	Devices      []OrgDevice     `json:"devices"`
	HandoffKeys  []OrgHandoffKey `json:"handoffKeys"`
}

type CreatedOrgDevice struct {
	ID        string    `json:"id"`
	OrgID     string    `json:"orgId"`
	Label     string    `json:"label"`
	APIKey    string    `json:"apiKey"`
	CreatedAt time.Time `json:"createdAt"`
}

type CreatedHandoffKey struct {
	Kid       string    `json:"kid"`
	OrgID     string    `json:"orgId"`
	Label     string    `json:"label"`
	Algorithm string    `json:"algorithm"`
	Secret    string    `json:"secret"`
	CreatedAt time.Time `json:"createdAt"`
}

type HandoffKeyLookup struct {
	OrgID       string
	OrgName     string
	Label       string
	SecretB64   string
	Algorithm   string
	AutoPublish bool
	AirSpot     bool
}

type HandoffRecord struct {
	TS  int64   `json:"ts"`
	CO2 float64 `json:"co2"`
}

type HandoffDecryptRequest struct {
	Kid                  string `json:"kid"`
	EncryptedDeviceID    string `json:"encryptedDeviceId"`
	EncryptedCO2         string `json:"encryptedCo2,omitempty"`
	EncryptedTemperature string `json:"encryptedTemperature,omitempty"`
	EncryptedHumidity    string `json:"encryptedHumidity,omitempty"`
	EncryptedPM25        string `json:"encryptedPm25,omitempty"`
	EncryptedInstrument  string `json:"encryptedInstrument,omitempty"`
	CompressedRecords    string `json:"compressedRecords,omitempty"`
	Timestamp            string `json:"timestamp,omitempty"`
	TimeZone             string `json:"timeZone,omitempty"`
}

type HandoffDecryptResult struct {
	OrgID        string          `json:"orgId,omitempty"`
	OrgName      string          `json:"orgName,omitempty"`
	KeyLabel     string          `json:"keyLabel,omitempty"`
	DeviceID     string          `json:"deviceId"`
	CO2          *float64        `json:"co2,omitempty"`
	Temperature  *float64        `json:"temperature,omitempty"`
	Humidity     *float64        `json:"humidity,omitempty"`
	PM25         *float64        `json:"pm25,omitempty"`
	Instrument   string          `json:"instrument,omitempty"`
	Records      []HandoffRecord `json:"records"`
	Timestamp    string          `json:"timestamp,omitempty"`
	HandoffToken string          `json:"handoffToken,omitempty"`
}

type GuestSubmissionInput struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Address      string    `json:"address"`
	PlaceType    *string   `json:"placeType,omitempty"`
	VenueID      *string   `json:"venueId,omitempty"`
	Latitude     float64   `json:"latitude"`
	Longitude    float64   `json:"longitude"`
	CO2          *float64  `json:"co2,omitempty"`
	Temperature  *float64  `json:"temperature,omitempty"`
	Humidity     *float64  `json:"humidity,omitempty"`
	PM25         *float64  `json:"pm25,omitempty"`
	ObservedAt   time.Time `json:"observedAt"`
	Instrument   string    `json:"instrument"`
	Notes        string    `json:"notes"`
	HandoffToken string    `json:"handoffToken,omitempty"`
}

type GuestSubmissionResult struct {
	ID               string  `json:"id"`
	Status           string  `json:"status"`
	DeviceVerified   bool    `json:"deviceVerified"`
	PublishedVenueID *string `json:"publishedVenueId,omitempty"`
}

type signedHandoffClaims struct {
	Kid         string   `json:"kid"`
	OrgID       string   `json:"orgId"`
	DeviceID    string   `json:"deviceId"`
	CO2         *float64 `json:"co2,omitempty"`
	Temperature *float64 `json:"temperature,omitempty"`
	Humidity    *float64 `json:"humidity,omitempty"`
	PM25        *float64 `json:"pm25,omitempty"`
	Exp         int64    `json:"exp"`
}

var ErrUnknownHandoffKey = errors.New("unknown or revoked handoff key")
var ErrHandoffDecrypt = errors.New("handoff decryption failed")
var ErrInvalidHandoff = errors.New("invalid handoff payload")

func randomB64URL(n int) (string, error) {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func decodeB64URL(input string) ([]byte, error) {
	normalized := strings.ReplaceAll(strings.ReplaceAll(strings.TrimSpace(input), "-", "+"), "_", "/")
	if rem := len(normalized) % 4; rem == 2 {
		normalized += "=="
	} else if rem == 3 {
		normalized += "="
	}
	return base64.StdEncoding.DecodeString(normalized)
}

// DecryptAESGCM matches the AirSpot / open ICAAN handoff format:
// base64url(16-byte IV || ciphertext || 16-byte GCM tag) using a 32-byte AES-256 key.
func DecryptAESGCM(encrypted string, secret []byte) (string, error) {
	if len(secret) != 32 {
		return "", ErrHandoffDecrypt
	}
	raw, err := decodeB64URL(encrypted)
	if err != nil || len(raw) < 32 {
		return "", ErrHandoffDecrypt
	}
	iv := raw[:16]
	ciphertextWithTag := raw[16:]
	block, err := aes.NewCipher(secret)
	if err != nil {
		return "", ErrHandoffDecrypt
	}
	gcm, err := cipher.NewGCMWithNonceSize(block, 16)
	if err != nil {
		return "", ErrHandoffDecrypt
	}
	plain, err := gcm.Open(nil, iv, ciphertextWithTag, nil)
	if err != nil {
		return "", ErrHandoffDecrypt
	}
	return string(plain), nil
}

func DecompressHandoffRecords(compressed string) ([]HandoffRecord, error) {
	if strings.TrimSpace(compressed) == "" {
		return []HandoffRecord{}, nil
	}
	raw, err := decodeB64URL(compressed)
	if err != nil || len(raw) > 128*1024 {
		return nil, ErrInvalidHandoff
	}
	gz, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, ErrInvalidHandoff
	}
	defer gz.Close()
	limited := io.LimitReader(gz, 512*1024+1)
	decompressed, err := io.ReadAll(limited)
	if err != nil || len(decompressed) > 512*1024 {
		return nil, ErrInvalidHandoff
	}
	var records []HandoffRecord
	if err := json.Unmarshal(decompressed, &records); err != nil || len(records) > 1000 {
		return nil, ErrInvalidHandoff
	}
	return records, nil
}

func (s *Store) ListOrganizations(ctx context.Context, subject string) ([]OrganizationSummary, error) {
	if !UUID(subject) {
		return nil, ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, "SELECT app.list_my_organizations()")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []OrganizationSummary{}
	for rows.Next() {
		var raw []byte
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		var org OrganizationSummary
		if err = json.Unmarshal(raw, &org); err != nil {
			return nil, err
		}
		out = append(out, org)
	}
	return out, rows.Err()
}

func (s *Store) CreateOrganization(ctx context.Context, subject, name string) (OrganizationSummary, error) {
	var out OrganizationSummary
	if !UUID(subject) {
		return out, ErrForbidden
	}
	name = strings.TrimSpace(name)
	if len(name) < 2 || len(name) > 120 {
		return out, errors.New("invalid organization name")
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return out, err
	}
	if err = tx.QueryRow(ctx, "SELECT id,name,role FROM app.create_organization($1)", name).Scan(&out.ID, &out.Name, &out.Role); err != nil {
		return out, err
	}
	out.Devices = []OrgDevice{}
	out.HandoffKeys = []OrgHandoffKey{}
	return out, tx.Commit(ctx)
}

func (s *Store) CreateOrgDevice(ctx context.Context, subject, orgID, label string) (CreatedOrgDevice, error) {
	var out CreatedOrgDevice
	if !UUID(subject) || !UUID(orgID) {
		return out, ErrForbidden
	}
	label = strings.TrimSpace(label)
	if len(label) > 120 {
		return out, errors.New("label too long")
	}
	rawKey, err := randomB64URL(32)
	if err != nil {
		return out, err
	}
	apiKey := "icaan_dev_" + rawKey
	sum := sha256.Sum256([]byte(apiKey))
	keyHash := hex.EncodeToString(sum[:])

	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return out, err
	}
	err = tx.QueryRow(ctx, "SELECT id,org_id,label,created_at FROM app.create_org_device($1,$2,$3)", orgID, label, keyHash).
		Scan(&out.ID, &out.OrgID, &out.Label, &out.CreatedAt)
	if err != nil {
		if strings.Contains(err.Error(), "42501") {
			return out, ErrForbidden
		}
		return out, err
	}
	out.APIKey = apiKey
	return out, tx.Commit(ctx)
}

func (s *Store) RevokeOrgDevice(ctx context.Context, subject, orgID, deviceID string) (bool, error) {
	if !UUID(subject) || !UUID(orgID) || !UUID(deviceID) {
		return false, ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return false, err
	}
	var changed bool
	if err = tx.QueryRow(ctx, "SELECT app.revoke_org_device($1,$2)", orgID, deviceID).Scan(&changed); err != nil {
		if strings.Contains(err.Error(), "42501") {
			return false, ErrForbidden
		}
		return false, err
	}
	return changed, tx.Commit(ctx)
}

func (s *Store) CreateOrgHandoffKey(ctx context.Context, subject, orgID, label string) (CreatedHandoffKey, error) {
	var out CreatedHandoffKey
	if !UUID(subject) || !UUID(orgID) {
		return out, ErrForbidden
	}
	label = strings.TrimSpace(label)
	if len(label) > 120 {
		return out, errors.New("label too long")
	}
	suffix, err := randomB64URL(9)
	if err != nil {
		return out, err
	}
	kid := "hk_" + suffix
	secretB64, err := randomB64URL(32)
	if err != nil {
		return out, err
	}

	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return out, err
	}
	err = tx.QueryRow(ctx, "SELECT kid,org_id,label,algorithm,created_at FROM app.create_org_handoff_key($1,$2,$3,$4)", orgID, kid, label, secretB64).
		Scan(&out.Kid, &out.OrgID, &out.Label, &out.Algorithm, &out.CreatedAt)
	if err != nil {
		if strings.Contains(err.Error(), "42501") {
			return out, ErrForbidden
		}
		return out, err
	}
	out.Secret = secretB64
	return out, tx.Commit(ctx)
}

func (s *Store) RevokeOrgHandoffKey(ctx context.Context, subject, orgID, kid string) (bool, error) {
	if !UUID(subject) || !UUID(orgID) || len(kid) < 3 || len(kid) > 80 {
		return false, ErrForbidden
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true)", subject); err != nil {
		return false, err
	}
	var changed bool
	if err = tx.QueryRow(ctx, "SELECT app.revoke_org_handoff_key($1,$2)", orgID, kid).Scan(&changed); err != nil {
		if strings.Contains(err.Error(), "42501") {
			return false, ErrForbidden
		}
		return false, err
	}
	return changed, tx.Commit(ctx)
}

func lookupEnvHandoffKey(kid string) (HandoffKeyLookup, bool) {
	for _, envName := range []string{"ICAAN_AIRSPOT_HANDOFF_JSON", "ICAAN_HANDOFF_KEYS_JSON", "NEXT_MAP_HMAC_KEYS_JSON"} {
		raw := strings.TrimSpace(os.Getenv(envName))
		if raw == "" {
			continue
		}
		var keys map[string]string
		if err := json.Unmarshal([]byte(raw), &keys); err != nil {
			continue
		}
		if secret, ok := keys[kid]; ok && secret != "" {
			if envName == "ICAAN_AIRSPOT_HANDOFF_JSON" {
				return HandoffKeyLookup{AirSpot: true, Label: "AirSpot", SecretB64: secret, Algorithm: "aes-256-gcm"}, true
			}
			return HandoffKeyLookup{
				OrgName:   "Configured Handoff Key",
				Label:     kid,
				SecretB64: secret,
				Algorithm: "aes-256-gcm",
			}, true
		}
	}
	return HandoffKeyLookup{}, false
}

func (s *Store) DecryptHandoff(ctx context.Context, req HandoffDecryptRequest) (HandoffDecryptResult, error) {
	var out HandoffDecryptResult
	kid := strings.TrimSpace(req.Kid)
	if kid == "" || req.EncryptedDeviceID == "" {
		return out, ErrInvalidHandoff
	}
	var key HandoffKeyLookup
	err := s.Pool.QueryRow(ctx, "SELECT org_id,org_name,label,secret_b64,algorithm,auto_publish FROM app.lookup_handoff_key($1)", kid).
		Scan(&key.OrgID, &key.OrgName, &key.Label, &key.SecretB64, &key.Algorithm, &key.AutoPublish)
	if err != nil {
		envKey, ok := lookupEnvHandoffKey(kid)
		if !ok {
			return out, ErrUnknownHandoffKey
		}
		key = envKey
	}
	secret, err := decodeB64URL(key.SecretB64)
	if err != nil || len(secret) != 32 {
		if len(key.SecretB64) == 32 {
			secret = []byte(key.SecretB64)
		} else {
			return out, ErrUnknownHandoffKey
		}
	}

	deviceID, err := DecryptAESGCM(req.EncryptedDeviceID, secret)
	if err != nil || strings.TrimSpace(deviceID) == "" || len(deviceID) > 160 {
		return out, ErrHandoffDecrypt
	}
	out.OrgID = key.OrgID
	out.OrgName = key.OrgName
	out.KeyLabel = key.Label
	out.DeviceID = strings.TrimSpace(deviceID)

	parseMetric := func(enc string, min, max float64) (*float64, error) {
		if strings.TrimSpace(enc) == "" {
			return nil, nil
		}
		plain, decErr := DecryptAESGCM(enc, secret)
		if decErr != nil {
			return nil, ErrHandoffDecrypt
		}
		v, parseErr := strconv.ParseFloat(strings.TrimSpace(plain), 64)
		if parseErr != nil || math.IsNaN(v) || math.IsInf(v, 0) || v < min || v > max {
			return nil, ErrInvalidHandoff
		}
		return &v, nil
	}

	if out.CO2, err = parseMetric(req.EncryptedCO2, 0, 100000); err != nil {
		return out, err
	}
	if out.Temperature, err = parseMetric(req.EncryptedTemperature, -80, 100); err != nil {
		return out, err
	}
	if out.Humidity, err = parseMetric(req.EncryptedHumidity, 0, 100); err != nil {
		return out, err
	}
	if out.PM25, err = parseMetric(req.EncryptedPM25, 0, 10000); err != nil {
		return out, err
	}
	if out.CO2 == nil && out.Temperature == nil && out.Humidity == nil && out.PM25 == nil {
		return out, ErrInvalidHandoff
	}

	if strings.TrimSpace(req.EncryptedInstrument) != "" {
		inst, decErr := DecryptAESGCM(req.EncryptedInstrument, secret)
		if decErr != nil {
			return out, ErrHandoffDecrypt
		}
		out.Instrument = strings.TrimSpace(inst)
		if len(out.Instrument) > 160 {
			return out, ErrInvalidHandoff
		}
	} else if key.Label != "" {
		out.Instrument = key.Label
	} else if key.OrgName != "" {
		out.Instrument = key.OrgName
	}

	records, err := DecompressHandoffRecords(req.CompressedRecords)
	if err != nil {
		return out, err
	}
	if req.Timestamp != "" {
		plain, err := DecryptAESGCM(req.Timestamp, secret)
		if err != nil {
			return out, ErrHandoffDecrypt
		}
		observed, err := handoffTime(strings.TrimSpace(plain), req.TimeZone, records, out.CO2)
		if err != nil {
			return out, err
		}
		out.Timestamp = observed.UTC().Format(time.RFC3339Nano)
	} else if key.AirSpot {
		// Live Activity and notification shortcuts carry the latest sample.
		// The app uses zero as a placeholder when its local history is empty.
		if len(records) == 0 || out.CO2 == nil || *out.CO2 <= 0 {
			return out, ErrInvalidHandoff
		}
		latest := records[len(records)-1]
		if latest.CO2 != *out.CO2 || latest.TS < 1e12 || latest.TS > 9999999999999 {
			return out, ErrInvalidHandoff
		}
		for _, r := range records {
			if r.TS > latest.TS {
				return out, ErrInvalidHandoff
			}
		}
		out.Timestamp = time.UnixMilli(latest.TS).UTC().Format(time.RFC3339Nano)
	}
	out.Records = records
	if key.AirSpot {
		// A shared app key allows prefill only. Do not expose a BLE identifier
		// or unrelated sensor history, or grant organisation privileges.
		out.DeviceID = ""
		out.Records = []HandoffRecord{}
		out.Instrument = "AirSpot"
	}
	if key.OrgID != "" {
		out.HandoffToken = signHandoffClaims(signedHandoffClaims{
			Kid:         kid,
			OrgID:       key.OrgID,
			DeviceID:    out.DeviceID,
			CO2:         out.CO2,
			Temperature: out.Temperature,
			Humidity:    out.Humidity,
			PM25:        out.PM25,
			Exp:         time.Now().Add(15 * time.Minute).Unix(),
		}, secret)
	}
	return out, nil
}

func signHandoffClaims(claims signedHandoffClaims, secret []byte) string {
	payload, err := json.Marshal(claims)
	if err != nil {
		return ""
	}
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte("icaan-handoff-v1:"))
	_, _ = mac.Write(payload)
	sig := mac.Sum(nil)
	return base64.RawURLEncoding.EncodeToString(payload) + "." + base64.RawURLEncoding.EncodeToString(sig)
}

func floatPtrEqual(a, b *float64) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return math.Abs(*a-*b) < 1e-6
}

func (s *Store) VerifyHandoffToken(ctx context.Context, token string, co2, temp, hum, pm25 *float64) (kid, orgID, deviceID string, verified bool) {
	parts := strings.Split(strings.TrimSpace(token), ".")
	if len(parts) != 2 {
		return "", "", "", false
	}
	payload, err := decodeB64URL(parts[0])
	if err != nil {
		return "", "", "", false
	}
	sig, err := decodeB64URL(parts[1])
	if err != nil {
		return "", "", "", false
	}
	var claims signedHandoffClaims
	if err := json.Unmarshal(payload, &claims); err != nil {
		return "", "", "", false
	}
	if claims.Kid == "" || claims.OrgID == "" || time.Now().Unix() > claims.Exp {
		return "", "", "", false
	}
	var secretB64 string
	err = s.Pool.QueryRow(ctx, "SELECT secret_b64 FROM app.lookup_handoff_key($1)", claims.Kid).Scan(&secretB64)
	if err != nil {
		return "", "", "", false
	}
	secret, err := decodeB64URL(secretB64)
	if err != nil || len(secret) != 32 {
		return "", "", "", false
	}
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte("icaan-handoff-v1:"))
	_, _ = mac.Write(payload)
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return "", "", "", false
	}
	if !floatPtrEqual(claims.CO2, co2) || !floatPtrEqual(claims.Temperature, temp) || !floatPtrEqual(claims.Humidity, hum) || !floatPtrEqual(claims.PM25, pm25) {
		return "", "", "", false
	}
	return claims.Kid, claims.OrgID, claims.DeviceID, true
}

func (g GuestSubmissionInput) Valid(now time.Time) bool {
	if !UUID(g.ID) || (g.VenueID != nil && !UUID(*g.VenueID)) {
		return false
	}
	if g.PlaceType != nil && !ValidPlaceType(*g.PlaceType) {
		return false
	}
	if len(strings.TrimSpace(g.Name)) == 0 || len(g.Name) > 160 || len(g.Address) > 300 || len(g.Instrument) > 160 || len(g.Notes) > 1000 {
		return false
	}
	if math.Abs(g.Latitude) > 90 || math.Abs(g.Longitude) > 180 {
		return false
	}
	if !validOptionalMetric(g.CO2, 0, 100000) || !validOptionalMetric(g.Temperature, -80, 100) || !validOptionalMetric(g.Humidity, 0, 100) || !validOptionalMetric(g.PM25, 0, 10000) {
		return false
	}
	if g.CO2 == nil && g.Temperature == nil && g.Humidity == nil && g.PM25 == nil {
		return false
	}
	if g.ObservedAt.Before(now.Add(-364*24*time.Hour)) || g.ObservedAt.After(now.Add(5*time.Minute)) {
		return false
	}
	return true
}

func (s *Store) SubmitGuest(ctx context.Context, ipHash, photoHash string, input GuestSubmissionInput, publish bool) (GuestSubmissionResult, error) {
	var out GuestSubmissionResult
	if !input.Valid(time.Now()) {
		return out, fmt.Errorf("invalid guest submission")
	}
	var kidPtr, orgPtr *string
	var deviceID string
	var verified bool
	if input.HandoffToken != "" {
		k, o, d, ok := s.VerifyHandoffToken(ctx, input.HandoffToken, input.CO2, input.Temperature, input.Humidity, input.PM25)
		if ok {
			kidPtr = &k
			orgPtr = &o
			deviceID = d
			verified = true
		}
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	if err := checkWindow(ctx, tx, input.ObservedAt); err != nil {
		return out, err
	}
	// Serialize the existence check and insert on the same lock as migration 027.
	if _, err = tx.Exec(ctx, "SELECT set_config('app.subject',$1,true),set_config('app.photo_key_hash',$2,true),pg_advisory_xact_lock(hashtextextended($3::uuid::text,0))", AnonymousSubject, photoHash, input.ID); err != nil {
		return out, err
	}
	var existing bool
	if publish {
		if err = tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM app.submissions WHERE subject=$1 AND id=$2)", AnonymousSubject, input.ID).Scan(&existing); err != nil {
			return out, err
		}
	}
	err = tx.QueryRow(
		ctx,
		`SELECT id,status,device_verified,published_venue_id FROM app.submit_guest_observation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
		input.ID, ipHash, input.Name, input.Address, input.Latitude, input.Longitude,
		input.CO2, input.Temperature, input.Humidity, input.PM25, input.ObservedAt,
		input.Instrument, input.Notes, input.VenueID, kidPtr, orgPtr, deviceID, verified, input.PlaceType,
	).Scan(&out.ID, &out.Status, &out.DeviceVerified, &out.PublishedVenueID)
	if err != nil {
		if strings.Contains(err.Error(), "42501") {
			return out, ErrForbidden
		}
		if strings.Contains(err.Error(), "23505") {
			return out, ErrConflict
		}
		if strings.Contains(err.Error(), "22023") {
			return out, ErrInvalidSelection
		}
		return out, err
	}
	if publish && !existing && out.Status == "pending" {
		venue, err := autoPublish(ctx, tx, AnonymousSubject, input.ID)
		if err != nil {
			return out, err
		}
		if venue != "" {
			out.Status = "published"
			out.PublishedVenueID = &venue
		}
	}
	return out, tx.Commit(ctx)
}
