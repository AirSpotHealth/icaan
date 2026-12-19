package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

type Place struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Address   string  `json:"address"`
	Longitude float64 `json:"longitude"`
	Latitude  float64 `json:"latitude"`
	Provider  string  `json:"provider"`
	PlaceType string  `json:"placeType,omitempty"`
}
type SearchResult struct {
	Venues         []Point `json:"venues"`
	Places         []Place `json:"places"`
	ExternalStatus string  `json:"externalStatus"`
	Attribution    string  `json:"attribution"`
}

var ErrSearchQuota = errors.New("external search quota exhausted")

type Geoapify struct {
	Key    string
	Client *http.Client
	// Called for EVERY upstream request, including requests that fail.
	Allow func(context.Context) bool
}
type providerPlace struct {
	PlaceID   string   `json:"place_id"`
	Name      string   `json:"name"`
	Formatted string   `json:"formatted"`
	Lon       *float64 `json:"lon"`
	Lat       *float64 `json:"lat"`
}

func (g Geoapify) request(ctx context.Context, path string, params url.Values, out any) error {
	if g.Allow != nil && !g.Allow(ctx) {
		return ErrSearchQuota
	}
	params.Set("apiKey", g.Key)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.geoapify.com"+path+"?"+params.Encode(), nil)
	if err != nil {
		return err
	}
	client := g.Client
	if client == nil {
		client = &http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("search provider request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("search provider status %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if err != nil || len(body) > 1<<20 {
		return errors.New("invalid provider response size")
	}
	return json.Unmarshal(body, out)
}
func HaversineKm(lat1, lon1, lat2, lon2 float64) float64 {
	const r = 6371.0
	dLat := (lat2 - lat1) * math.Pi / 180
	dLon := (lon2 - lon1) * math.Pi / 180
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(lat1*math.Pi/180)*math.Cos(lat2*math.Pi/180)*math.Sin(dLon/2)*math.Sin(dLon/2)
	return 2 * r * math.Asin(math.Sqrt(math.Min(1, a)))
}

func BoundsCenter(b Bounds) (lon, lat float64) {
	lon = (b.West + b.East) / 2
	if b.West > b.East {
		lon += 180
		if lon > 180 {
			lon -= 360
		}
	}
	return lon, (b.South + b.North) / 2
}

func (g Geoapify) Search(ctx context.Context, q string, b Bounds) ([]Place, error) {
	lon, lat := BoundsCenter(b)
	return g.SearchNear(ctx, q, lon, lat)
}

func (g Geoapify) SearchNear(ctx context.Context, q string, lon, lat float64) ([]Place, error) {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	bias := "proximity:" + strconv.FormatFloat(lon, 'f', 6, 64) + "," + strconv.FormatFloat(lat, 'f', 6, 64)
	// Address autocomplete and named venues are distinct APIs. Bound both; never
	// enumerate all businesses in a region to implement a search box.
	var address struct {
		Results []providerPlace `json:"results"`
	}
	var places struct {
		Features []struct {
			Properties providerPlace `json:"properties"`
		} `json:"features"`
	}
	addressDone := make(chan error, 1)
	go func() {
		addressDone <- g.request(ctx, "/v1/geocode/autocomplete", url.Values{"text": {q}, "limit": {"5"}, "format": {"json"}, "bias": {bias}}, &address)
	}()
	placeErr := g.request(ctx, "/v2/places", url.Values{"name": {q}, "categories": {"commercial,catering,education,healthcare,accommodation,entertainment,leisure,office"}, "limit": {"5"}, "bias": {bias}}, &places)
	addressErr := <-addressDone
	out := []Place{}
	seen := map[string]bool{}
	add := func(p providerPlace) {
		if len(out) >= 10 || p.PlaceID == "" || len(p.PlaceID) > 2048 || seen[p.PlaceID] || len(p.Name) > 1000 || len(p.Formatted) > 1000 || p.Lon == nil || p.Lat == nil {
			return
		}
		if math.IsNaN(*p.Lon) || math.IsNaN(*p.Lat) || math.Abs(*p.Lon) > 180 || math.Abs(*p.Lat) > 90 {
			return
		}
		if p.Name == "" {
			p.Name = p.Formatted
		}
		if p.Name == "" {
			return
		}
		seen[p.PlaceID] = true
		out = append(out, Place{p.PlaceID, p.Name, p.Formatted, *p.Lon, *p.Lat, "geoapify", ""})
	}
	for i, p := range places.Features {
		if i >= 5 {
			break
		}
		add(p.Properties)
	}
	for i, p := range address.Results {
		if i >= 5 {
			break
		}
		add(p)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return HaversineKm(lat, lon, out[i].Latitude, out[i].Longitude) <
			HaversineKm(lat, lon, out[j].Latitude, out[j].Longitude)
	})
	return out, errors.Join(addressErr, placeErr)
}

type MapboxSearch struct {
	Token   string
	Referer string
	Client  *http.Client
	// Called for EVERY upstream request, including requests that fail.
	Allow func(context.Context) bool
}

func (m MapboxSearch) SearchNear(ctx context.Context, q string, lon, lat float64) ([]Place, error) {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	if m.Allow != nil && !m.Allow(ctx) {
		return []Place{}, ErrSearchQuota
	}
	params := url.Values{
		"q":            {q},
		"proximity":    {strconv.FormatFloat(lon, 'f', 6, 64) + "," + strconv.FormatFloat(lat, 'f', 6, 64)},
		"limit":        {"8"},
		"access_token": {m.Token},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.mapbox.com/search/searchbox/v1/forward?"+params.Encode(), nil)
	if err != nil {
		return []Place{}, err
	}
	if m.Referer != "" {
		req.Header.Set("Referer", m.Referer)
	}
	client := m.Client
	if client == nil {
		client = &http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	resp, err := client.Do(req)
	if err != nil {
		return []Place{}, errors.New("search provider request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return []Place{}, fmt.Errorf("search provider status %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if err != nil || len(body) > 1<<20 {
		return []Place{}, errors.New("invalid provider response size")
	}
	var payload struct {
		Features []struct {
			ID       string `json:"id"`
			Geometry struct {
				Coordinates []float64 `json:"coordinates"`
			} `json:"geometry"`
			Properties struct {
				MapboxID       string   `json:"mapbox_id"`
				Name           string   `json:"name"`
				FullAddress    string   `json:"full_address"`
				PlaceFormatted string   `json:"place_formatted"`
				POICategoryIDs []string `json:"poi_category_ids"`
				POICategory    []string `json:"poi_category"`
				Coordinates    *struct {
					Longitude float64 `json:"longitude"`
					Latitude  float64 `json:"latitude"`
				} `json:"coordinates"`
			} `json:"properties"`
		} `json:"features"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return []Place{}, err
	}
	out := []Place{}
	seen := map[string]bool{}
	for _, f := range payload.Features {
		if len(out) >= 10 {
			break
		}
		id := f.Properties.MapboxID
		if id == "" {
			id = f.ID
		}
		if id == "" || len(id) > 2048 || seen[id] {
			continue
		}
		var pLon, pLat float64
		hasCoord := false
		if len(f.Geometry.Coordinates) >= 2 {
			pLon, pLat = f.Geometry.Coordinates[0], f.Geometry.Coordinates[1]
			hasCoord = true
		} else if f.Properties.Coordinates != nil {
			pLon, pLat = f.Properties.Coordinates.Longitude, f.Properties.Coordinates.Latitude
			hasCoord = true
		}
		if !hasCoord || math.IsNaN(pLon) || math.IsNaN(pLat) || math.Abs(pLon) > 180 || math.Abs(pLat) > 90 {
			continue
		}
		addr := f.Properties.FullAddress
		if addr == "" {
			addr = f.Properties.PlaceFormatted
		}
		name := f.Properties.Name
		if name == "" {
			name = addr
		}
		if name == "" || len(name) > 1000 || len(addr) > 1000 {
			continue
		}
		seen[id] = true
		out = append(out, Place{
			ID:        id,
			Name:      name,
			Address:   addr,
			Longitude: pLon,
			Latitude:  pLat,
			Provider:  "mapbox",
			PlaceType: mapMapboxCategory(f.Properties.POICategoryIDs, f.Properties.POICategory),
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		return HaversineKm(lat, lon, out[i].Latitude, out[i].Longitude) <
			HaversineKm(lat, lon, out[j].Latitude, out[j].Longitude)
	})
	return out, nil
}

func mapMapboxCategory(ids, labels []string) string {
	all := make([]string, 0, len(ids)+len(labels))
	for _, s := range ids {
		all = append(all, strings.ToLower(s))
	}
	for _, s := range labels {
		all = append(all, strings.ToLower(s))
	}
	for _, c := range all {
		switch {
		case strings.Contains(c, "hospital"), strings.Contains(c, "medical"), strings.Contains(c, "clinic"), strings.Contains(c, "doctor"), strings.Contains(c, "dentist"), strings.Contains(c, "pharmacy"), strings.Contains(c, "health"):
			return "healthcare"
		case strings.Contains(c, "library"):
			return "library"
		case strings.Contains(c, "school"), strings.Contains(c, "university"), strings.Contains(c, "college"), strings.Contains(c, "education"), strings.Contains(c, "childcare"), strings.Contains(c, "kindergarten"):
			return "education"
		case strings.Contains(c, "coffee"), strings.Contains(c, "cafe"), strings.Contains(c, "restaurant"), strings.Contains(c, "food"), strings.Contains(c, "bar"), strings.Contains(c, "bakery"), strings.Contains(c, "pub"):
			return "food_drink"
		case strings.Contains(c, "gym"), strings.Contains(c, "fitness"), strings.Contains(c, "sport"), strings.Contains(c, "yoga"), strings.Contains(c, "pool"):
			return "fitness"
		case strings.Contains(c, "transit"), strings.Contains(c, "train"), strings.Contains(c, "subway"), strings.Contains(c, "bus"), strings.Contains(c, "airport"), strings.Contains(c, "ferry"), strings.Contains(c, "station"):
			return "transport"
		case strings.Contains(c, "cinema"), strings.Contains(c, "theater"), strings.Contains(c, "theatre"), strings.Contains(c, "museum"), strings.Contains(c, "entertainment"), strings.Contains(c, "music"), strings.Contains(c, "gallery"):
			return "entertainment"
		case strings.Contains(c, "salon"), strings.Contains(c, "barber"), strings.Contains(c, "beauty"), strings.Contains(c, "spa"), strings.Contains(c, "nail"):
			return "beauticians"
		case strings.Contains(c, "office"), strings.Contains(c, "coworking"), strings.Contains(c, "corporate"):
			return "office"
		case strings.Contains(c, "shop"), strings.Contains(c, "store"), strings.Contains(c, "supermarket"), strings.Contains(c, "grocery"), strings.Contains(c, "mall"), strings.Contains(c, "retail"), strings.Contains(c, "market"):
			return "retail"
		}
	}
	return ""
}
