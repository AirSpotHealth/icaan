package httpapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"icaan/api/lib/services"
	"io"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func batchInputFixture() map[string]any {
	return map[string]any{
		"deviceId": "11111111-1111-4111-8111-111111111111", "backfill": false,
		"events": []any{map[string]any{
			"id": "22222222-2222-4222-8222-222222222222", "observedAt": time.Now().UTC(),
			"co2": 0, "temperature": 0, "humidity": 0, "pm25": 0,
			"source": "isolated-input-test", "schemaVersion": 1, "qualityFlags": []string{},
		}},
	}
}

func submissionInputFixture() map[string]any {
	return map[string]any{
		"id": "33333333-3333-4333-8333-333333333333", "name": "Isolated input test",
		"address": "", "latitude": 0, "longitude": 0, "co2": 0,
		"observedAt": time.Now().UTC(), "instrument": "", "notes": "",
		"temperature": 0, "humidity": 0, "pm25": 0,
	}
}

func inputJSON(t *testing.T, value any) []byte {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestRequiredReadingFieldsPreserveExplicitZero(t *testing.T) {
	batch, err := decodeBatch(bytes.NewReader(inputJSON(t, batchInputFixture())))
	if err != nil || batch.Validate(time.Now()) != nil || batch.Events[0].CO2 != 0 || batch.Backfill || batch.Events[0].QualityFlags == nil {
		t.Fatalf("valid explicit zero/false/empty array rejected: %v", err)
	}
	submission, err := decodeSubmission(bytes.NewReader(inputJSON(t, submissionInputFixture())))
	if err != nil || !submission.Valid(time.Now()) || (submission.CO2 == nil || *submission.CO2 != 0) || submission.Latitude != 0 || submission.Longitude != 0 {
		t.Fatalf("valid zero coordinate/reading rejected: %v", err)
	}
	for _, value := range []*float64{submission.Temperature, submission.Humidity, submission.PM25, batch.Events[0].Temperature, batch.Events[0].Humidity, batch.Events[0].PM25} {
		if value == nil || *value != 0 {
			t.Fatal("explicit optional zero lost")
		}
	}
}

func TestBatchMissingAndNullFieldsAreRejectedBeforeAuthentication(t *testing.T) {
	handler := New(nil, Config{}).Handler()
	for _, nested := range []bool{false, true} {
		fields := batchInputFields
		if nested {
			fields = eventInputFields
		}
		for key, required := range fields {
			for _, null := range []bool{false, true} {
				if !null && !required {
					continue
				}
				t.Run(fmt.Sprintf("nested=%v/%s/null=%v", nested, key, null), func(t *testing.T) {
					body := batchInputFixture()
					target := body
					if nested {
						target = body["events"].([]any)[0].(map[string]any)
					}
					delete(target, key)
					if null {
						target[key] = nil
					}
					request := httptest.NewRequest("POST", "/api/v1/measurements/batches", bytes.NewReader(inputJSON(t, body)))
					response := httptest.NewRecorder()
					handler.ServeHTTP(response, request)
					if response.Code != 400 {
						t.Fatalf("invalid request escaped structural validation: %d", response.Code)
					}
				})
			}
		}
	}
}

func TestSubmissionMissingNullAndServerOwnedFields(t *testing.T) {
	for key, required := range submissionInputFields {
		for _, null := range []bool{false, true} {
			if !null && !required {
				continue
			}
			body := submissionInputFixture()
			delete(body, key)
			if null {
				body[key] = nil
			}
			if _, err := decodeSubmission(bytes.NewReader(inputJSON(t, body))); err == nil {
				t.Fatalf("accepted missing/null field %s (null=%v)", key, null)
			}
		}
	}
	for _, field := range []string{"status", "reviewNote", "createdAt", "publishedVenueId", "CO2"} {
		body := submissionInputFixture()
		body[field] = ""
		if _, err := decodeSubmission(bytes.NewReader(inputJSON(t, body))); err == nil {
			t.Fatalf("accepted unsupported field %s", field)
		}
	}
}

func TestInputFramingDuplicatesAndNullFlagElements(t *testing.T) {
	raw := inputJSON(t, batchInputFixture())
	for _, bad := range [][]byte{
		append(append([]byte{}, raw...), []byte(" {}")...),
		[]byte("null"), []byte("[]"), []byte("{\"deviceId\":\"invalid\xff\"}"),
		bytes.Replace(raw, []byte(`"co2":0`), []byte(`"co2":0,"\u0063o2":900`), 1),
		bytes.Replace(raw, []byte(`"backfill":false`), []byte(`"backfill":false,"backfill":true`), 1),
		bytes.Replace(raw, []byte(`"qualityFlags":[]`), []byte(`"qualityFlags":[null]`), 1),
		bytes.Replace(raw, []byte(`"co2":0`), []byte(`"co2":"0"`), 1),
		bytes.Replace(raw, []byte(`"co2":0`), []byte(`"co2":true`), 1),
	} {
		if _, err := decodeBatch(bytes.NewReader(bad)); err == nil {
			t.Fatalf("accepted malformed/ambiguous input: %q", bad)
		}
	}
	handler := New(nil, Config{}).Handler()
	request := httptest.NewRequest("POST", "/api/v1/measurements/batches", strings.NewReader(strings.Repeat(" ", (1<<20)+1)))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != 400 {
		t.Fatalf("oversized input escaped limit: %d", response.Code)
	}
}

// Compare parser cost on identical valid payloads. The permissive reference is
// test-only and is never an option in the server. This is not an API/load test.
func BenchmarkBatchDecoding(b *testing.B) {
	previous := func(r io.Reader) (services.Batch, error) {
		var batch services.Batch
		d := json.NewDecoder(r)
		d.DisallowUnknownFields()
		if err := d.Decode(&batch); err != nil {
			return batch, err
		}
		var extra any
		if err := d.Decode(&extra); err != io.EOF {
			return batch, errInputObject
		}
		return batch, nil
	}
	for _, count := range []int{1, 500} {
		body := batchInputFixture()
		events := make([]any, count)
		for i := range events {
			event := batchInputFixture()["events"].([]any)[0].(map[string]any)
			event["id"] = fmt.Sprintf("22222222-2222-4222-8222-%012d", i)
			events[i] = event
		}
		body["events"] = events
		raw, err := json.Marshal(body)
		if err != nil {
			b.Fatal(err)
		}
		for _, decoder := range []struct {
			name string
			run  func(io.Reader) (services.Batch, error)
		}{{"previous", previous}, {"strict", decodeBatch}} {
			b.Run(fmt.Sprintf("events=%d/%s", count, decoder.name), func(b *testing.B) {
				b.SetBytes(int64(len(raw)))
				b.ReportAllocs()
				for b.Loop() {
					batch, err := decoder.run(bytes.NewReader(raw))
					if err != nil || len(batch.Events) != count {
						b.Fatal("invalid decode", err)
					}
				}
			})
		}
	}
}

func TestCorrectionInputSeparatesServerOwnedFields(t *testing.T) {
	body := submissionInputFixture()
	body["revisesId"] = "44444444-4444-4444-8444-444444444444"
	input, err := decodeSubmission(bytes.NewReader(inputJSON(t, body)))
	if err != nil || !input.Valid(time.Now()) || input.RevisesID == nil {
		t.Fatal("valid correction rejected", err)
	}
	for _, field := range []string{"revisedById", "priorReviewNote"} {
		body[field] = "55555555-5555-4555-8555-555555555555"
		if _, err = decodeSubmission(bytes.NewReader(inputJSON(t, body))); err == nil {
			t.Fatal("server-owned field accepted", field)
		}
		delete(body, field)
	}
	body["revisesId"] = body["id"]
	input, err = decodeSubmission(bytes.NewReader(inputJSON(t, body)))
	if err == nil && input.Valid(time.Now()) {
		t.Fatal("self revision accepted")
	}
}
