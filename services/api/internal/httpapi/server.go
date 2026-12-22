package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/coder/websocket"
	"golang.org/x/sync/singleflight"
	"icaan/api/lib/services"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Config struct {
	CognitoPool, CognitoClient       string
	TrustProxy                       bool
	Origin, AuthURL, AuthKey, GeoKey string
	MapboxToken                      string
	LegacyAuthURL, LegacyAuthKey     string
	SearchDailyLimit                 int
	AutoApproveSubmissions           bool
	AutoApproveOrgs                  bool
}
type Server struct {
	cognitoTransport http.RoundTripper
	limits           limits
	store            *services.Store
	cfg              Config
	uploads, streams chan struct{}
	mu               sync.Mutex
	revision         int64
	changed          chan struct{}
	nextSearch       time.Time
	draining         bool
	liveConnections  map[*websocket.Conn]context.CancelFunc
	liveHandlers     sync.WaitGroup
	liveUpdates      singleflight.Group
}

func New(s *services.Store, c Config) *Server {
	return &Server{
		store: s, cfg: c, cognitoTransport: http.DefaultTransport,
		uploads: make(chan struct{}, 8), streams: make(chan struct{}, 150),
		changed:         make(chan struct{}),
		liveConnections: make(map[*websocket.Conn]context.CancelFunc),
	}
}
func (s *Server) Watch(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			n, e := s.store.Revision(ctx)
			if e == nil {
				s.mu.Lock()
				if n > s.revision {
					s.revision = n
					close(s.changed)
					s.changed = make(chan struct{})
				}
				s.mu.Unlock()
			}
		}
	}
}
func (s *Server) Handler() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /api/v1/account", s.account)
	m.HandleFunc("POST /api/v1/account/settings", s.settings)
	m.HandleFunc("GET /api/v1/profile", s.profile)
	m.HandleFunc("POST /api/v1/profile", s.profile)
	m.HandleFunc("GET /api/v1/organizations", s.organizations)
	m.HandleFunc("POST /api/v1/organizations", s.organizations)
	m.HandleFunc("GET /api/v1/review/organizations", s.reviewOrganizations)
	m.HandleFunc("POST /api/v1/review/organizations", s.reviewOrganizations)
	m.HandleFunc("GET /api/v1/organizations/{id}/devices/{deviceId}/assignment", s.sensorSetup)
	m.HandleFunc("POST /api/v1/organizations/{id}/devices/{deviceId}/assignment", s.sensorSetup)
	m.HandleFunc("POST /api/v1/organizations/{id}/devices", s.createOrgDevice)
	m.HandleFunc("POST /api/v1/organizations/{id}/devices/{deviceId}/revoke", s.revokeOrgDevice)
	m.HandleFunc("POST /api/v1/organizations/{id}/handoff-keys/{kid}/revoke", s.revokeOrgHandoffKey)
	m.HandleFunc("POST /api/v1/handoff/decrypt", s.decryptHandoff)
	m.HandleFunc("POST /api/v1/submissions/guest", s.guestSubmission)
	m.HandleFunc("POST /api/v1/submissions/{id}/photo", s.attachSubmissionPhoto)
	m.HandleFunc("GET /api/v1/photos/{id}", s.getSubmissionPhoto)
	m.HandleFunc("POST /api/v1/reports", s.reportReading)
	m.HandleFunc("GET /api/v1/review/reports", s.reviewReports)
	m.HandleFunc("POST /api/v1/review/reports", s.reviewReports)
	m.HandleFunc("GET /api/v1/review", s.review)
	m.HandleFunc("POST /api/v1/review", s.review)
	m.HandleFunc("GET /api/v1/submissions", s.submissions)
	m.HandleFunc("POST /api/v1/submissions", s.submissions)
	m.HandleFunc("POST /api/v1/measurements/{id}/approval", s.approve)
	m.HandleFunc("GET /healthz", s.health)
	m.HandleFunc("POST /api/v1/contributions", s.contribute)
	m.HandleFunc("POST /api/v1/measurements/batches", s.ingest)
	m.HandleFunc("GET /api/v1/map/snapshot", s.snapshot)
	m.HandleFunc("GET /api/v1/map/tiles/{z}/{x}/{y}", s.tile)
	m.HandleFunc("GET /api/v1/live", s.live)
	m.HandleFunc("GET /api/v1/venues/{id}", s.detail)
	m.HandleFunc("GET /api/v1/venues/{id}/history", s.history)
	m.HandleFunc("GET /api/v1/search", s.search)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Vary", "Origin")
		if r.Header.Get("Origin") == s.cfg.Origin {
			w.Header().Set("Access-Control-Allow-Origin", s.cfg.Origin)
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Photo-Key")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Expose-Headers", "X-Next-Cursor, Retry-After")
		}
		if r.Method == "OPTIONS" {
			if r.Header.Get("Origin") != s.cfg.Origin {
				fail(w, 403, "forbidden", "Origin not allowed")
				return
			}
			w.WriteHeader(204)
			return
		}
		if r.URL.Path != "/api/v1/live" {
			ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
			defer cancel()
			r = r.WithContext(ctx)
		}
		if s.guardRequest(w, r) {
			m.ServeHTTP(w, r)
		}
	})
}
func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int, code, msg string) {
	write(w, status, map[string]any{"error": map[string]string{"code": code, "message": msg}})
}
func internal(w http.ResponseWriter, e error) {
	slog.Error("request failed", "error", e)
	fail(w, 503, "unavailable", "Service temporarily unavailable")
}
func parseBounds(r *http.Request) (services.Bounds, error) {
	var b services.Bounds
	ptrs := []*float64{&b.West, &b.South, &b.East, &b.North}
	for i, k := range []string{"west", "south", "east", "north"} {
		v, e := strconv.ParseFloat(r.URL.Query().Get(k), 64)
		if e != nil {
			return b, e
		}
		*ptrs[i] = v
	}
	if !b.Valid() {
		return b, errors.New("invalid bounds")
	}
	return b, nil
}
func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	if e := s.store.Health(r.Context()); e != nil {
		internal(w, e)
		return
	}
	write(w, 200, map[string]string{"status": "ok"})
}
func (s *Server) principal(r *http.Request, device string) (services.Principal, error) {
	header := r.Header.Get("Authorization")
	if strings.HasPrefix(header, "Device ") {
		return s.store.Device(r.Context(), strings.TrimPrefix(header, "Device "))
	}
	subject, err := s.subject(r)
	if err != nil {
		return services.Principal{}, err
	}
	return s.store.UserDevice(r.Context(), subject, device)
}

var errIdentityUnavailable = errors.New("identity provider unavailable")

func (s *Server) ingest(w http.ResponseWriter, r *http.Request) {
	select {
	case s.uploads <- struct{}{}:
		defer func() { <-s.uploads }()
	default:
		w.Header().Set("Retry-After", "2")
		fail(w, 429, "busy", "Retry with backoff")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	b, e := decodeBatch(r.Body)
	if e != nil {
		fail(w, 400, "invalid_json", "Invalid batch")
		return
	}
	if e := b.Validate(time.Now()); e != nil {
		fail(w, 422, "invalid_batch", e.Error())
		return
	}
	p, e := s.principal(r, b.DeviceID)
	if e != nil {
		fail(w, 401, "unauthorized", "Valid credentials required")
		return
	}
	if p.DeviceID != b.DeviceID {
		fail(w, 403, "forbidden", "Device not authorised")
		return
	}
	if !s.guard("device:"+p.DeviceID, 120, w) {
		return
	}
	out, e := s.store.Ingest(r.Context(), p, b)
	if errors.Is(e, services.ErrWindow) {
		fail(w, 400, "invalid_time", services.ErrWindow.Error())
		return
	}
	if errors.Is(e, services.ErrConflict) {
		fail(w, 409, "conflict", e.Error())
		return
	}
	if errors.Is(e, services.ErrForbidden) {
		fail(w, 403, "forbidden", e.Error())
		return
	}
	if e != nil {
		internal(w, e)
		return
	}
	write(w, 200, out)
}
func (s *Server) snapshot(w http.ResponseWriter, r *http.Request) {
	filter, filterErr := services.ParseMapFilter(r.URL.Query())
	if filterErr != nil {
		fail(w, 400, "invalid_filter", "Use a valid measurement, CO2 range and observation date range")
		return
	}
	b, e := parseBounds(r)
	if e != nil {
		fail(w, 400, "invalid_bounds", "Valid bounds required")
		return
	}
	out, e := s.store.Snapshot(r.Context(), b, filter)
	if e != nil {
		internal(w, e)
		return
	}
	write(w, 200, out)
}
func (s *Server) tile(w http.ResponseWriter, r *http.Request) {
	filter, filterErr := services.ParseMapFilter(r.URL.Query())
	if filterErr != nil {
		fail(w, 400, "invalid_filter", "Use a valid measurement, CO2 range and observation date range")
		return
	}
	z, e := strconv.Atoi(r.PathValue("z"))
	x, e2 := strconv.Atoi(r.PathValue("x"))
	y, e3 := strconv.Atoi(r.PathValue("y"))
	if e != nil || e2 != nil || e3 != nil || !services.TileValid(z, x, y) {
		fail(w, 400, "invalid_tile", "Invalid tile coordinates")
		return
	}
	data, e := s.store.Tile(r.Context(), z, x, y, filter)
	if e != nil {
		internal(w, e)
		return
	}
	w.Header().Set("Content-Type", "application/vnd.mapbox-vector-tile")
	w.Header().Set("Cache-Control", "public, max-age=0, s-maxage=30, must-revalidate")
	w.Write(data)
}
func (s *Server) detail(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !services.UUID(id) {
		fail(w, 400, "invalid_id", "Invalid venue ID")
		return
	}
	out, e := s.store.Detail(r.Context(), id)
	if services.NotFound(e) {
		fail(w, 404, "not_found", "Published venue not found")
		return
	}
	if e != nil {
		internal(w, e)
		return
	}
	write(w, 200, out)
}
func (s *Server) history(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	from, e := time.Parse(time.RFC3339, r.URL.Query().Get("from"))
	to, e2 := time.Parse(time.RFC3339, r.URL.Query().Get("to"))
	if !services.UUID(id) || e != nil || e2 != nil || !to.After(from) || from.Year() < 1 || to.Year() < 1 {
		fail(w, 400, "invalid_range", "Use an increasing date range")
		return
	}
	// Split only on UTC hour boundaries so partial edge buckets never repeat.
	next := ""
	if to.Sub(from) > 31*24*time.Hour {
		to = from.UTC().Truncate(time.Hour).Add(31 * 24 * time.Hour)
		next = to.Format(time.RFC3339)
	}
	out, e := s.store.History(r.Context(), id, from, to)
	if e != nil {
		internal(w, e)
		return
	}
	if next != "" {
		w.Header().Set("X-Next-Cursor", next)
	}
	write(w, 200, out)
}
func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	b, e := parseBounds(r)
	if e != nil || len(q) < 3 || len(q) > 200 {
		fail(w, 400, "invalid_query", "Query must be 3–200 bytes with valid bounds")
		return
	}
	nearLon, nearLat := services.BoundsCenter(b)
	if rawLat, rawLon := r.URL.Query().Get("nearLat"), r.URL.Query().Get("nearLng"); rawLat != "" && rawLon != "" {
		if lat, err1 := strconv.ParseFloat(rawLat, 64); err1 == nil && lat >= -90 && lat <= 90 {
			if lon, err2 := strconv.ParseFloat(rawLon, 64); err2 == nil && lon >= -180 && lon <= 180 {
				nearLat, nearLon = lat, lon
			}
		}
	}
	venues, e := s.store.SearchNear(r.Context(), q, nearLon, nearLat, true)
	if e != nil {
		internal(w, e)
		return
	}
	out := services.SearchResult{Venues: venues, Places: []services.Place{}, ExternalStatus: "disabled", Attribution: "Geoapify / OpenStreetMap contributors"}
	if s.cfg.MapboxToken != "" {
		out.Attribution = "Mapbox"
	}
	if (s.cfg.MapboxToken != "" || s.cfg.GeoKey != "") && r.URL.Query().Get("external") != "false" {
		s.mu.Lock()
		allowed := !time.Now().Before(s.nextSearch)
		if allowed {
			s.nextSearch = time.Now().Add(500 * time.Millisecond)
		}
		s.mu.Unlock()
		out.ExternalStatus = "rate_limited"
		if allowed {
			allow := func(ctx context.Context) bool { return s.store.SearchCredit(ctx, s.cfg.SearchDailyLimit) }
			var places []services.Place
			var err error
			if s.cfg.MapboxToken != "" {
				referer := strings.TrimRight(s.cfg.Origin, "/") + "/"
				places, err = (services.MapboxSearch{Token: s.cfg.MapboxToken, Referer: referer, Allow: allow}).SearchNear(r.Context(), q, nearLon, nearLat)
				if err != nil && !errors.Is(err, services.ErrSearchQuota) && s.cfg.GeoKey != "" {
					places, err = (services.Geoapify{Key: s.cfg.GeoKey, Allow: allow}).SearchNear(r.Context(), q, nearLon, nearLat)
					out.Attribution = "Geoapify / OpenStreetMap contributors"
				}
			} else {
				places, err = (services.Geoapify{Key: s.cfg.GeoKey, Allow: allow}).SearchNear(r.Context(), q, nearLon, nearLat)
			}
			out.Places = places
			out.ExternalStatus = "ok"
			if err != nil {
				out.ExternalStatus = "unavailable"
				if errors.Is(err, services.ErrSearchQuota) {
					out.ExternalStatus = "quota_exhausted"
				}
				if len(places) > 0 {
					out.ExternalStatus = "partial"
				}
			}
		}
	}
	write(w, 200, out)
}
func (s *Server) live(w http.ResponseWriter, r *http.Request) {
	filter, filterErr := services.ParseMapFilter(r.URL.Query())
	if filterErr != nil {
		fail(w, 400, "invalid_filter", "Use a valid measurement, CO2 range and observation date range")
		return
	}
	b, e := parseBounds(r)
	if e != nil {
		fail(w, 400, "invalid_bounds", "Valid bounds required")
		return
	}
	if r.Header.Get("Origin") != s.cfg.Origin {
		fail(w, 403, "forbidden", "Origin not allowed")
		return
	}
	select {
	case s.streams <- struct{}{}:
		defer func() { <-s.streams }()
	default:
		fail(w, 503, "busy", "Live channel at capacity")
		return
	}
	origin, _ := url.Parse(s.cfg.Origin)
	c, e := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: []string{origin.Host}})
	if e != nil {
		return
	}
	streamContext, release, tracked := s.trackStream(r.Context(), c)
	if !tracked {
		_ = c.CloseNow()
		return
	}
	defer release()
	defer c.CloseNow()
	ctx := c.CloseRead(streamContext)
	last := int64(-1)
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for {
		s.mu.Lock()
		signal := s.changed
		rev := s.revision
		s.mu.Unlock()
		if rev > last {
			frame, err := s.liveFrame(ctx, r.URL.RawQuery, last, rev, func(readCtx context.Context) (liveFrame, error) {
				snap, err := s.store.Snapshot(readCtx, b, filter)
				if err != nil {
					return liveFrame{}, err
				}
				kind := "snapshot"
				points, resync := []services.Point{}, true
				if last >= 0 {
					kind = "delta"
					points, resync = s.store.LiveDelta(readCtx, last, snap)
				}
				data, err := json.Marshal(map[string]any{"type": kind, "revision": snap.Revision, "points": points, "count": len(snap.Points), "resync": filter.Active() || resync})
				return liveFrame{snap.Revision, data}, err
			})
			if err != nil {
				return
			}
			writeCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			err = c.Write(writeCtx, websocket.MessageText, frame.data)
			cancel()
			if err != nil {
				return
			}
			last = frame.revision
		}
		select {
		case <-ctx.Done():
			return
		case <-signal:
		case <-tick.C:
			pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			e = c.Ping(pingCtx)
			cancel()
			if e != nil {
				return
			}
		}
	}
}
