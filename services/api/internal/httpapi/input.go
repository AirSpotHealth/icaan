package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"icaan/api/lib/services"
	"io"
	"unicode/utf8"
)

// Field names and requiredness come from OpenAPI. Types/ranges remain enforced
// by strict model decoding and service validation; this is not a JSON Schema engine.
type objectFields map[string]bool

var errInputObject = errors.New("invalid request object")

func readInput(r io.Reader) ([]byte, error) {
	// The HTTP handler wraps this reader with its route-specific MaxBytesReader.
	raw, err := io.ReadAll(r)
	if err != nil || !utf8.Valid(raw) {
		return nil, errInputObject
	}
	return raw, nil
}

func inputObject(raw []byte, allowed objectFields) (map[string]json.RawMessage, error) {
	d := json.NewDecoder(bytes.NewReader(raw))
	start, err := d.Token()
	if err != nil || start != json.Delim('{') {
		return nil, errInputObject
	}
	fields := make(map[string]json.RawMessage, len(allowed))
	for d.More() {
		token, err := d.Token()
		if err != nil {
			return nil, errInputObject
		}
		key, ok := token.(string)
		_, known := allowed[key]
		if !ok || !known || fields[key] != nil {
			return nil, errInputObject
		}
		var value json.RawMessage
		if d.Decode(&value) != nil || bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			return nil, errInputObject
		}
		fields[key] = value
	}
	end, err := d.Token()
	if err != nil || end != json.Delim('}') {
		return nil, errInputObject
	}
	if _, err = d.Token(); err != io.EOF {
		return nil, errInputObject
	}
	for key, required := range allowed {
		if required && fields[key] == nil {
			return nil, errInputObject
		}
	}
	return fields, nil
}

func decodeInputModel(raw []byte, target any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	return d.Decode(target)
}

func decodeBatch(r io.Reader) (services.Batch, error) {
	var batch services.Batch
	raw, err := readInput(r)
	if err != nil {
		return batch, err
	}
	fields, err := inputObject(raw, batchInputFields)
	if err != nil {
		return batch, err
	}
	if err = decodeInputModel(raw, &batch); err != nil {
		return batch, err
	}
	// Preserve the existing 422 service response for invalid batch cardinality.
	if len(batch.Events) < 1 || len(batch.Events) > 500 {
		return batch, nil
	}
	var events []json.RawMessage
	if err = json.Unmarshal(fields["events"], &events); err != nil {
		return batch, err
	}
	for _, event := range events {
		values, err := inputObject(event, eventInputFields)
		if err != nil {
			return batch, err
		}
		var flags []json.RawMessage
		if err = json.Unmarshal(values["qualityFlags"], &flags); err != nil {
			return batch, err
		}
		for _, flag := range flags {
			if bytes.Equal(bytes.TrimSpace(flag), []byte("null")) {
				return batch, errInputObject
			}
		}
	}
	return batch, nil
}

func decodeSubmission(r io.Reader) (*services.Submission, error) {
	raw, err := readInput(r)
	if err != nil {
		return nil, err
	}
	if _, err = inputObject(raw, submissionInputFields); err != nil {
		return nil, err
	}
	input := &services.Submission{}
	if err = decodeInputModel(raw, input); err != nil {
		return nil, err
	}
	return input, nil
}
