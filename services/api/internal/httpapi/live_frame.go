package httpapi

import (
	"context"
	"strconv"
	"time"
)

type liveFrame struct {
	revision int64
	data     []byte
}

// Only concurrent public deltas with identical viewport, filters and revision
// range share work. Never retain results or reuse an initial snapshot.
func (s *Server) liveFrame(ctx context.Context, query string, after, revision int64, load func(context.Context) (liveFrame, error)) (liveFrame, error) {
	if after < 0 {
		return load(ctx)
	}
	key := strconv.FormatInt(after, 10) + ":" + strconv.FormatInt(revision, 10) + ":" + query
	result, err, _ := s.liveUpdates.Do(key, func() (any, error) {
		// A disconnect by the first viewer must not cancel the other viewers' read.
		readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 4*time.Second)
		defer cancel()
		return load(readCtx)
	})
	if err != nil {
		return liveFrame{}, err
	}
	return result.(liveFrame), nil
}
