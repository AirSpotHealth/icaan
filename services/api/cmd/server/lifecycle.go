package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"time"
)

// Serve closes its listener as soon as Shutdown starts. Keep the process alive
// until normal handlers and hijacked live connections have both drained.
func serveUntilStopped(ctx context.Context, server *http.Server, listener net.Listener, timeout time.Duration, stopStreams func(context.Context) error) error {
	served := make(chan error, 1)
	go func() { served <- server.Serve(listener) }()
	var serveErr error
	var finished bool
	select {
	case serveErr = <-served:
		finished = true
	case <-ctx.Done():
	}
	drain, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	streams := make(chan error, 1)
	go func() { streams <- stopStreams(drain) }()
	shutdownErr := server.Shutdown(drain)
	if shutdownErr != nil {
		_ = server.Close()
	}
	streamsErr := <-streams
	if !finished {
		serveErr = <-served
	}
	if errors.Is(serveErr, http.ErrServerClosed) {
		serveErr = nil
	}
	return errors.Join(serveErr, shutdownErr, streamsErr)
}
