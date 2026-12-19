package httpapi

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

// Absolute deadlines preserve offered load after short stalls. A Ticker drops
// ticks for slow receivers, silently stretching a fixed-count benchmark.
type loadPacer struct {
	start    time.Time
	interval time.Duration
}

func (p loadPacer) wait(ctx context.Context, slot int) (time.Duration, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	due := p.start.Add(time.Duration(slot) * p.interval)
	if delay := time.Until(due); delay > 0 {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return 0, ctx.Err()
		case <-timer.C:
		}
	}
	return time.Since(due), nil
}

func TestLoadPacerRecoversOfferedRateAfterStall(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		pacer := loadPacer{start, 10 * time.Millisecond}
		var late int
		for slot := 1; slot <= 10; slot++ {
			lag, err := pacer.wait(context.Background(), slot)
			if err != nil {
				t.Fatal(err)
			}
			if lag > 0 {
				late++
			}
			if slot == 3 {
				time.Sleep(35 * time.Millisecond)
			}
		}
		if elapsed := time.Since(start); elapsed != 100*time.Millisecond || late != 3 {
			t.Fatalf("schedule stretched or stall hidden: elapsed=%s late=%d", elapsed, late)
		}
	})
}
func TestLoadPacerCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		pacer := loadPacer{time.Now(), time.Second}
		ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
		defer cancel()
		if _, err := pacer.wait(ctx, 1); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("future slot: %v", err)
		}
		if _, err := pacer.wait(ctx, 0); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("past slot: %v", err)
		}
	})
}
