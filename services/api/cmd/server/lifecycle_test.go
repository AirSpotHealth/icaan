package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"testing"
	"time"
)

func localListener(t *testing.T) net.Listener {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	return listener
}
func waitResult(t *testing.T, result <-chan error) error {
	t.Helper()
	select {
	case err := <-result:
		return err
	case <-time.After(3 * time.Second):
		t.Fatal("server did not stop within test deadline")
		return nil
	}
}
func TestServeLifecycleWaitsForActiveRequest(t *testing.T) {
	listener := localListener(t)
	entered, release, draining := make(chan struct{}), make(chan struct{}), make(chan struct{})
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		select {
		case <-release:
			w.WriteHeader(http.StatusCreated)
		case <-r.Context().Done():
		}
	})}
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stopped := make(chan error, 1)
	go func() {
		stopped <- serveUntilStopped(ctx, server, listener, time.Second, func(context.Context) error { close(draining); return nil })
	}()
	response := make(chan error, 1)
	go func() {
		client := http.Client{Timeout: 2 * time.Second}
		res, err := client.Post("http://"+listener.Addr().String(), "application/json", nil)
		if err == nil {
			res.Body.Close()
			if res.StatusCode != http.StatusCreated {
				err = errors.New("in-flight request lost its successful response")
			}
		}
		response <- err
	}()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("handler did not start")
	}
	cancel()
	<-draining
	select {
	case err := <-stopped:
		t.Fatalf("server returned before the request finished: %v", err)
	default:
	}
	close(release)
	if err := waitResult(t, response); err != nil {
		t.Fatal(err)
	}
	if err := waitResult(t, stopped); err != nil {
		t.Fatal(err)
	}
}
func TestServeLifecycleWaitsForStreams(t *testing.T) {
	listener := localListener(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	entered, release := make(chan struct{}), make(chan struct{})
	stopped := make(chan error, 1)
	go func() {
		stopped <- serveUntilStopped(ctx, &http.Server{}, listener, time.Second, func(context.Context) error { close(entered); <-release; return nil })
	}()
	<-entered
	select {
	case <-stopped:
		t.Fatal("server returned before stream cleanup")
	default:
	}
	close(release)
	if err := waitResult(t, stopped); err != nil {
		t.Fatal(err)
	}
}
func TestServeLifecycleDeadlineClosesRequests(t *testing.T) {
	listener := localListener(t)
	entered, closed := make(chan struct{}), make(chan struct{})
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { close(entered); <-r.Context().Done(); close(closed) })}
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stopped := make(chan error, 1)
	go func() {
		stopped <- serveUntilStopped(ctx, server, listener, 50*time.Millisecond, func(ctx context.Context) error { <-ctx.Done(); return ctx.Err() })
	}()
	go func() {
		client := http.Client{Timeout: 2 * time.Second}
		res, _ := client.Get("http://" + listener.Addr().String())
		if res != nil {
			res.Body.Close()
		}
	}()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("handler did not start")
	}
	cancel()
	if err := waitResult(t, stopped); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected deadline, got %v", err)
	}
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("request context was not cancelled")
	}
}
func TestServeLifecycleReportsListenerFailure(t *testing.T) {
	listener := localListener(t)
	listener.Close()
	cleaned := false
	err := serveUntilStopped(context.Background(), &http.Server{}, listener, time.Second, func(context.Context) error { cleaned = true; return nil })
	if err == nil || !cleaned {
		t.Fatalf("listener failure/cleanup not reported: %v, %v", err, cleaned)
	}
}
