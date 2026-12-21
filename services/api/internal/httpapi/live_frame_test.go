package httpapi

import (
	"context"
	"sync/atomic"
	"testing"
	"testing/synctest"
)

func TestConcurrentPublicFrames(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := new(Server)
		var calls atomic.Int32
		release := make(chan struct{})
		done := make(chan struct{}, 10)
		run := func(ctx context.Context, query string, after, rev int64) {
			go func() {
				defer func() { done <- struct{}{} }()
				f, err := s.liveFrame(ctx, query, after, rev, func(readCtx context.Context) (liveFrame, error) {
					calls.Add(1)
					<-release
					return liveFrame{revision: rev, data: []byte(query)}, readCtx.Err()
				})
				if err != nil || f.revision != rev || string(f.data) != query {
					t.Errorf("wrong frame %+v, %v", f, err)
				}
			}()
		}
		ctx := context.Background()
		first, disconnect := context.WithCancel(ctx)
		run(first, "west=1", 3, 4)
		synctest.Wait()
		run(ctx, "west=1", 3, 4)
		run(ctx, "west=2", 3, 4)
		run(ctx, "west=1&metric=humidity", 3, 4)
		run(ctx, "west=1", 2, 4)
		run(ctx, "west=1", 3, 5)
		run(ctx, "west=1", -1, 4)
		run(ctx, "west=1", -1, 4)
		synctest.Wait()
		disconnect()
		close(release)
		for range 8 {
			<-done
		}
		if n := calls.Load(); n != 7 {
			t.Fatalf("got %d reads, want 7", n)
		}
		run(ctx, "west=1", 3, 4)
		<-done
		if calls.Load() != 8 {
			t.Fatal("frame was cached after completion")
		}
	})
}
