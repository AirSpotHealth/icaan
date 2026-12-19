package httpapi

import (
	"context"
	"sync"

	"github.com/coder/websocket"
)

func (s *Server) trackStream(parent context.Context, conn *websocket.Conn) (context.Context, func(), bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.draining {
		return nil, nil, false
	}
	ctx, cancel := context.WithCancel(parent)
	s.liveConnections[conn] = cancel
	s.liveHandlers.Add(1)
	return ctx, func() {
		cancel()
		s.mu.Lock()
		delete(s.liveConnections, conn)
		s.mu.Unlock()
		s.liveHandlers.Done()
	}, true
}

// StopStreams is terminal: no new stream can register once draining begins.
// http.Server.Shutdown does not close or wait for WebSocket connections.
func (s *Server) StopStreams(ctx context.Context) error {
	s.mu.Lock()
	s.draining = true
	connections := make(map[*websocket.Conn]context.CancelFunc, len(s.liveConnections))
	for conn, cancel := range s.liveConnections {
		connections[conn] = cancel
	}
	s.mu.Unlock()
	var closing sync.WaitGroup
	for conn, cancel := range connections {
		closing.Add(1)
		go func() {
			defer closing.Done()
			_ = conn.Close(websocket.StatusGoingAway, "Server restarting")
			cancel()
		}()
	}
	done := make(chan struct{})
	go func() {
		closing.Wait()
		s.liveHandlers.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		for conn, cancel := range connections {
			cancel()
			_ = conn.CloseNow()
		}
		return ctx.Err()
	}
}
