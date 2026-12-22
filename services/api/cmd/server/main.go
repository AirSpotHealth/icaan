package main

import (
	"context"
	"errors"
	"fmt"
	"icaan/api/internal/httpapi"
	"icaan/api/lib/services"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		slog.Error("server stopped", "error", err)
		os.Exit(1)
	}
}

func run(ctx context.Context) error {
	database := os.Getenv("DATABASE_URL")
	origin := os.Getenv("WEB_ORIGIN")
	u, e := url.Parse(origin)
	if database == "" || e != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return errors.New("DATABASE_URL and valid WEB_ORIGIN required")
	}
	auth := os.Getenv("AIRSPOT_AUTH_URL")
	legacyAuth := os.Getenv("LEGACY_AIRSPOT_AUTH_URL")
	if err := services.ValidateIdentityProviders(auth, os.Getenv("AIRSPOT_AUTH_ANON_KEY"), legacyAuth, os.Getenv("LEGACY_AIRSPOT_AUTH_ANON_KEY")); err != nil {
		return err
	}
	s, e := services.New(ctx, database)
	if e != nil {
		return fmt.Errorf("startup failed: %w", e)
	}
	defer s.Pool.Close()
	limit := 2000
	if v := os.Getenv("SEARCH_DAILY_LIMIT"); v != "" {
		limit, e = strconv.Atoi(v)
		if e != nil || limit < 0 {
			return errors.New("SEARCH_DAILY_LIMIT must be a non-negative integer")
		}
	}
	api := httpapi.New(s, httpapi.Config{
		CognitoPool: os.Getenv("ICAAN_COGNITO_POOL"), CognitoClient: os.Getenv("ICAAN_COGNITO_CLIENT"),
		Origin:                 origin,
		AuthURL:                auth,
		AuthKey:                os.Getenv("AIRSPOT_AUTH_ANON_KEY"),
		LegacyAuthURL:          legacyAuth,
		LegacyAuthKey:          os.Getenv("LEGACY_AIRSPOT_AUTH_ANON_KEY"),
		GeoKey:                 os.Getenv("GEOAPIFY_API_KEY"),
		MapboxToken:            os.Getenv("MAPBOX_SEARCH_TOKEN"),
		SearchDailyLimit:       limit,
		TrustProxy:             os.Getenv("TRUST_PROXY") == "true",
		AutoApproveSubmissions: os.Getenv("AUTO_APPROVE_SUBMISSIONS") == "true",
		AutoApproveOrgs:        os.Getenv("AUTO_APPROVE_ORGS") == "true",
	})
	// Keep revision publication running while acknowledged uploads drain.
	watchContext, stopWatch := context.WithCancel(context.Background())
	watched := make(chan struct{})
	go func() { defer close(watched); api.Watch(watchContext) }()
	defer func() { stopWatch(); <-watched }()
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	server := http.Server{Addr: net.JoinHostPort(os.Getenv("BIND_HOST"), port), Handler: api.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 20 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16384}
	listener, e := net.Listen("tcp", server.Addr)
	if e != nil {
		return e
	}
	slog.Info("listening", "port", port)
	// Leave five seconds inside the configured 20-second platform kill window.
	return serveUntilStopped(ctx, &server, listener, 15*time.Second, api.StopStreams)
}
