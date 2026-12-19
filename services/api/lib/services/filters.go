package services

import (
	"errors"
	"math"
	"net/url"
	"strconv"
	"time"
)

type MapFilter struct {
	Metric       string
	PlaceType    string
	Min, Max     float64
	Since, Until *time.Time
}

func DefaultMapFilter() MapFilter { return MapFilter{Max: 100000} }
func ParseMapFilter(q url.Values) (MapFilter, error) {
	f := DefaultMapFilter()
	if values, ok := q["metric"]; ok {
		if len(values) != 1 {
			return f, errors.New("invalid measurement")
		}
		f.Metric = values[0]
		switch f.Metric {
		case "co2", "temperature", "humidity", "pm25":
		default:
			return f, errors.New("invalid measurement")
		}
	}
	if values, ok := q["placeType"]; ok {
		if len(values) != 1 || (values[0] != "" && !ValidPlaceType(values[0])) {
			return f, errors.New("invalid placeType")
		}
		f.PlaceType = values[0]
	}
	for key, dst := range map[string]*float64{"co2Min": &f.Min, "co2Max": &f.Max} {
		if value := q.Get(key); value != "" {
			v, e := strconv.ParseFloat(value, 64)
			if e != nil || math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 100000 {
				return f, errors.New("invalid CO2 range")
			}
			*dst = v
		}
	}
	for key, dst := range map[string]**time.Time{"since": &f.Since, "until": &f.Until} {
		if value := q.Get(key); value != "" {
			v, e := time.Parse(time.RFC3339, value)
			if e != nil {
				return f, e
			}
			*dst = &v
		}
	}
	if f.Min > f.Max || (f.Since != nil && f.Until != nil && !f.Until.After(*f.Since)) {
		return f, errors.New("invalid range")
	}
	return f, nil
}
func (f MapFilter) Active() bool {
	return f.Measurement() != "co2" || f.PlaceType != "" || f.Min != 0 || f.Max != 100000 || f.Since != nil || f.Until != nil
}

func (f MapFilter) Measurement() string {
	if f.Metric == "" {
		return "co2"
	}
	return f.Metric
}
