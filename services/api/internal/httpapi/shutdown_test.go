package httpapi

import (
	"context"
	"errors"
	"github.com/coder/websocket"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func streamFixture(t *testing.T) (*Server, *websocket.Conn, <-chan struct{}) {
	t.Helper()
	api := New(nil, Config{})
	entered, finished := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		ctx, release, ok := api.trackStream(r.Context(), conn)
		if !ok {
			conn.CloseNow()
			return
		}
		defer func() { close(finished); release() }()
		defer conn.CloseNow()
		close(entered)
		<-conn.CloseRead(ctx).Done()
	}))
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("stream did not register")
	}
	return api, conn, finished
}
func TestStreamDrainClosesWithGoingAwayAndWaitsForHandler(t *testing.T) {
	api, conn, finished := streamFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	read := make(chan error, 1)
	go func() { _, _, err := conn.Read(ctx); read <- err }()
	if err := api.StopStreams(ctx); err != nil {
		t.Fatal(err)
	}
	if code := websocket.CloseStatus(<-read); code != websocket.StatusGoingAway {
		t.Fatalf("close code = %v", code)
	}
	select {
	case <-finished:
	default:
		t.Fatal("shutdown returned before stream handler finished")
	}
	if _, _, ok := api.trackStream(context.Background(), conn); ok {
		t.Fatal("new stream accepted during shutdown")
	}
}
func TestStreamDrainDeadlineCancelsUnresponsivePeer(t *testing.T) {
	api, _, finished := streamFixture(t)
	// No peer Read: it will not acknowledge the close handshake.
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := api.StopStreams(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected deadline, got %v", err)
	}
	select {
	case <-finished:
	case <-time.After(time.Second):
		t.Fatal("stream handler remained active after deadline")
	}
}
