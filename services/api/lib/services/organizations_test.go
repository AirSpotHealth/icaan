package services

import (
	"bytes"
	"compress/gzip"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"testing"
)

func encryptTestAESGCM(t *testing.T, plaintext string, secret []byte) string {
	t.Helper()
	block, err := aes.NewCipher(secret)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCMWithNonceSize(block, 16)
	if err != nil {
		t.Fatal(err)
	}
	iv := make([]byte, 16)
	if _, err := rand.Read(iv); err != nil {
		t.Fatal(err)
	}
	sealed := gcm.Seal(nil, iv, []byte(plaintext), nil)
	combined := append(iv, sealed...)
	return base64.RawURLEncoding.EncodeToString(combined)
}

func TestDecryptAESGCMRoundTrip(t *testing.T) {
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		t.Fatal(err)
	}
	enc := encryptTestAESGCM(t, "742.5", secret)
	got, err := DecryptAESGCM(enc, secret)
	if err != nil {
		t.Fatalf("expected decrypt success, got %v", err)
	}
	if got != "742.5" {
		t.Fatalf("expected 742.5, got %q", got)
	}

	wrongKey := make([]byte, 32)
	if _, err := DecryptAESGCM(enc, wrongKey); err == nil {
		t.Fatalf("expected failure with wrong key")
	}
}

func TestDecompressHandoffRecords(t *testing.T) {
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	_, _ = gz.Write([]byte(`[{"ts":1731123900,"co2":657},{"ts":1731124200,"co2":710}]`))
	_ = gz.Close()
	encoded := base64.RawURLEncoding.EncodeToString(buf.Bytes())

	records, err := DecompressHandoffRecords(encoded)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(records) != 2 || records[0].CO2 != 657 || records[1].CO2 != 710 {
		t.Fatalf("unexpected records: %+v", records)
	}
}
