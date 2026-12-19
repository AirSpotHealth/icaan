package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"icaan/api/lib/services"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Keep request bursts separate from durable daily publication quotas.
type quotaWindow struct {
	until time.Time
	count int
}
type limits struct {
	mu       sync.Mutex
	counters map[string]quotaWindow
	sweep    time.Time
}

func (l *limits) allow(key string, max int, now time.Time) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.counters == nil {
		l.counters = make(map[string]quotaWindow)
	}
	if !now.Before(l.sweep) {
		for k, v := range l.counters {
			if !now.Before(v.until) {
				delete(l.counters, k)
			}
		}
		l.sweep = now.Add(time.Minute)
	}
	v, found := l.counters[key]
	if !found && len(l.counters) >= 50000 {
		return 60
	}
	if !now.Before(v.until) {
		v = quotaWindow{until: now.Add(time.Minute)}
	}
	if v.count >= max {
		return int((v.until.Sub(now) + time.Second - 1) / time.Second)
	}
	v.count++
	l.counters[key] = v
	return 0
}
func secondsToMidnight(t time.Time) string {
	return strconv.Itoa(int((t.UTC().Truncate(24*time.Hour).Add(24*time.Hour).Sub(t) + time.Second - 1) / time.Second))
}
func digest(value string) string { h := sha256.Sum256([]byte(value)); return hex.EncodeToString(h[:]) }
func photoKey(r *http.Request) string {
	key := r.Header.Get("X-Photo-Key")
	if !services.UUID(key) {
		return ""
	}
	return digest("photo:" + key)
}

// Caddy passes its peer as the final XFF address. Only configured edge
// networks may supply the original visitor. The web proxy forwards XFF alone.
var edgeNetworks = func() []netip.Prefix {
	var result []netip.Prefix
	for _, raw := range strings.Fields(os.Getenv("CLOUDFLARE_PROXY_CIDRS")) {
		result = append(result, netip.MustParsePrefix(raw))
	}
	return result
}()

func visitorIP(peer net.IP, header string, networks []netip.Prefix) net.IP {
	if header == "" {
		return peer
	}
	addr, ok := netip.AddrFromSlice(peer)
	if !ok {
		return peer
	}
	for _, network := range networks {
		if network.Contains(addr.Unmap()) {
			if visitor := net.ParseIP(header); visitor != nil {
				return visitor
			}
			break
		}
	}
	return peer
}

func (s *Server) clientHash(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	// Only enable on an origin reachable exclusively through the configured proxy.
	if s.cfg.TrustProxy && (ip.IsLoopback() || ip.IsPrivate()) {
		parts := strings.Split(r.Header.Get("X-Forwarded-For"), ",")
		if forwarded := net.ParseIP(strings.TrimSpace(parts[len(parts)-1])); forwarded != nil {
			ip = visitorIP(forwarded, r.Header.Get("CF-Connecting-IP"), edgeNetworks)
		}
	}
	return digest("icaan-guest-v1:" + ip.String())
}
func (s *Server) guard(key string, max int, w http.ResponseWriter) bool {
	if wait := s.limits.allow(key, max, time.Now()); wait > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(wait))
		fail(w, 429, "limited", "Too many requests. Wait a minute and try again.")
		return false
	}
	return true
}
func (s *Server) guardRequest(w http.ResponseWriter, r *http.Request) bool {
	path := r.URL.Path
	if path == "/healthz" || !strings.HasPrefix(path, "/api/v1/") {
		return true
	}
	group, max := "read", 600
	switch {
	case path == "/api/v1/reports":
		group, max = "reports", 10
	case path == "/api/v1/measurements/batches":
		return true // Per authenticated device plus bounded concurrent work.
	case strings.HasSuffix(path, "/photo"):
		group, max = "photo", 30
	case r.Method == "POST":
		group, max = "writes", 180
	case path == "/api/v1/search":
		group, max = "search", 90
	case strings.HasPrefix(path, "/api/v1/map/tiles/"):
		group, max = "tiles", 3000
	}
	return s.guard(group+s.clientHash(r), max, w)
}
