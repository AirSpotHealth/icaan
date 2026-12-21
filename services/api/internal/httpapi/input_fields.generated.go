// Code generated from contracts/openapi.json; DO NOT EDIT.
package httpapi

var contributionFields = objectFields{
	"co2":         false,
	"deviceRef":   false,
	"humidity":    false,
	"id":          true,
	"latitude":    true,
	"longitude":   true,
	"name":        true,
	"needsReview": false,
	"observedAt":  true,
	"placeType":   false,
	"pm25":        false,
	"receivedAt":  true,
	"sourceCode":  true,
	"temperature": false,
}

var batchInputFields = objectFields{
	"backfill": true,
	"deviceId": true,
	"events":   true,
}

var eventInputFields = objectFields{
	"co2":           true,
	"humidity":      false,
	"id":            true,
	"observedAt":    true,
	"pm25":          false,
	"qualityFlags":  true,
	"schemaVersion": true,
	"source":        true,
	"temperature":   false,
}

var guestInputFields = objectFields{
	"address":      false,
	"co2":          false,
	"handoffToken": false,
	"humidity":     false,
	"id":           true,
	"instrument":   false,
	"latitude":     true,
	"longitude":    true,
	"name":         true,
	"notes":        false,
	"observedAt":   true,
	"placeType":    false,
	"pm25":         false,
	"temperature":  false,
	"venueId":      false,
}

var submissionInputFields = objectFields{
	"address":     true,
	"co2":         false,
	"humidity":    false,
	"id":          true,
	"instrument":  true,
	"latitude":    true,
	"longitude":   true,
	"name":        true,
	"notes":       true,
	"observedAt":  true,
	"placeType":   false,
	"pm25":        false,
	"revisesId":   false,
	"temperature": false,
	"venueId":     false,
}

var reportInputFields = objectFields{
	"reason":   true,
	"revision": true,
	"venueId":  true,
}

var checkReportFields = objectFields{
	"id": true,
}

var sensorAssignmentFields = objectFields{
	"autoPublish":     true,
	"effectiveAt":     false,
	"latitude":        false,
	"longitude":       false,
	"name":            false,
	"previousVenueId": false,
	"venueId":         false,
}
