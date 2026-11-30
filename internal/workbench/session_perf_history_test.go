//go:build !js && !android && !ios

package workbench

import (
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestHistoryPerfReplacesFileSnapshot(t *testing.T) {
	var a *app
	var s *session
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = &app{cx: cx}
		s = &session{perf: core.NewSignal(cx, replyPerf{})}
		return core.View{}
	})
	a.cx.Post(func() {
		a.publishHistoryPerf(s, []piMessage{{Role: "assistant", DurationMs: 1000, Usage: &piUsage{Input: 900, Output: 100, CacheRead: 100}}})
		live := replyMeasurement{Start: a.cx.Now()}
		s.perf.Update(func(p replyPerf) replyPerf { p.Live = live; return p })
		// pi's compacted/branched transcript replaces the file's first view.
		a.publishHistoryPerf(s, []piMessage{{Role: "assistant", DurationMs: 2000, Usage: &piUsage{Input: 20, Output: 40, CacheRead: 30}}})
		p := s.perf.GetUntracked()
		if p.rate() != 20 || p.SumOutput != 40 || p.SumTime != 2*time.Second || p.LastPrompt != 90 || p.averageHit() != 60 || p.Live.Start != live.Start {
			t.Errorf("authoritative history retained file metrics or lost the live request: %+v", p)
		}
		a.publishHistoryPerf(s, nil)
		p = s.perf.GetUntracked()
		if p.HasReplySpeed || p.HasHit || p.SumTime != 0 || p.LastPrompt != 0 || p.Live.Start != live.Start {
			t.Errorf("empty history did not clear old metrics or lost the live request: %+v", p)
		}
	})
	screen.Settle()
}
