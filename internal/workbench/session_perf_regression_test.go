//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestComposerReplyRetainsStreamPace(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	onNativeUI(t, screen, built, func() {
		p := replyPerf{Total: 10 * time.Second, TTFT: 2 * time.Second, Stream: 8 * time.Second, Output: 800,
			Deltas: 20, SumTime: 10 * time.Second, SumOutput: 800, StreamTime: 8 * time.Second, StreamOutput: 800,
			HasReplySpeed: true, HasTTFT: true}
		text, ok := built.composerReplyGroup(sess, p)
		if !ok || !strings.Contains(text, "流式 100 tok/s · 均速 100 tok/s") {
			t.Errorf("completed reply pace = %q, want retained streaming pace and mean", text)
		}
		built.setReplySpeedMode("end-to-end")
		text, _ = built.composerReplyGroup(sess, p)
		if !strings.Contains(text, "端到端 80 tok/s · 均速 80 tok/s") {
			t.Errorf("end-to-end pace = %q, want same measured replies with request waiting", text)
		}
	})
}

func TestReplyPerfWireTimingAndCumulativeUsage(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	base := built.cx.Now()
	onNativeUI(t, screen, built, func() {
		sess.reply = replyMeasurement{Start: base}
		sess.perf.Set(replyPerf{})
	})
	emit := func(after time.Duration, record string) {
		t.Helper()
		var ev piEvent
		if err := json.Unmarshal([]byte(record), &ev); err != nil {
			t.Fatal(err)
		}
		ev.arrived = base.Add(after)
		built.onPiEvent(sess, ev)
		screen.Settle()
	}
	emit(500*time.Millisecond, `{"type":"message_start","message":{"role":"assistant"}}`)
	emit(time.Second, `{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"分析"}}`)
	emit(2*time.Second, `{"type":"message_update","usage":{"output":20},"assistantMessageEvent":{"type":"text_delta","delta":"正文"}}`)
	emit(3*time.Second, `{"type":"message_update","usage":{"output":40},"assistantMessageEvent":{"type":"toolcall_delta","delta":"{\"path\":"}}`)
	emit(4*time.Second, `{"type":"message_update","usage":{"output":80}}`)
	onNativeUI(t, screen, built, func() {
		if r := sess.reply; r.Output != 80 || r.Deltas != 3 || !r.First.Equal(base.Add(time.Second)) {
			t.Errorf("wire measurement = %+v; usage must be cumulative and first arrival must precede UI flush", r)
		}
	})
	emit(5*time.Second, `{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"正文"}],"usage":{"input":10,"output":100,"cacheRead":90,"totalTokens":200}}}`)
	onNativeUI(t, screen, built, func() {
		p := sess.perf.GetUntracked()
		if p.TTFT != 2*time.Second || p.Total != 5*time.Second || p.Stream != 4*time.Second || p.speed(true) != 25 || p.rate() != 20 || p.Estimated {
			t.Errorf("settled perf = %+v; want TTFT 2s, total 5s, stream 4s, 25/20 tok/s reported", p)
		}
		if !p.Live.Start.IsZero() || p.LastPrompt != 200 {
			t.Errorf("settled live/context = %+v", p)
		}
		// A tool running after completion cannot change either speed.
		if next := p.current(base.Add(time.Hour)); next.rate() != 20 || next.speed(true) != 25 {
			t.Errorf("completed speed kept running: %+v", next)
		}
	})
}

func TestReplyPerfEstimatesAndStreamFilters(t *testing.T) {
	base := time.Unix(100, 0)
	for _, tc := range []struct {
		name           string
		stream         time.Duration
		output, deltas int
		want           bool
	}{
		{"incremental", time.Second, 100, 2, true},
		{"short-window", 199 * time.Millisecond, 10, 2, false},
		{"batched-output", time.Second, 101, 2, false},
		{"no-first-output", 0, 100, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := replyPerf{Total: 2 * time.Second, Stream: tc.stream, Output: tc.output, Deltas: tc.deltas, HasReplySpeed: true}
			if got := p.speed(true) > 0; got != tc.want {
				t.Errorf("stream speed = %v, want measurable=%v", p.speed(true), tc.want)
			}
			if p.rate() != float64(tc.output)/2 {
				t.Error("stream rejection affected end-to-end speed")
			}
		})
	}
	var a *app
	var s *session
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = &app{cx: cx}
		s = &session{reply: replyMeasurement{Start: base}, perf: core.NewSignal(cx, replyPerf{})}
		return core.View{}
	})
	a.cx.Post(func() {
		var ev piEvent
		_ = json.Unmarshal([]byte(`{"usage":{"output":0},"assistantMessageEvent":{"type":"toolcall_delta","delta":"中文abcd"}}`), &ev)
		a.observeReplyDelta(s, ev, base.Add(time.Second))
		s.reply.End = base.Add(2 * time.Second)
		a.noteReplyPerf(s, usageInfo{}, true)
		p := s.perf.GetUntracked()
		if !p.Estimated || p.Output != 3 || p.rate() != 1.5 {
			t.Errorf("estimate = %+v, want clearly marked text/thinking/tool estimate", p)
		}
		if rate, estimated := p.averageSpeed(false); rate != 1.5 || !estimated {
			t.Errorf("estimated mean = %v/%v", rate, estimated)
		}
		s.reply = replyMeasurement{Start: base.Add(10 * time.Second), End: base.Add(11 * time.Second), Output: 9, Reported: true}
		a.noteReplyPerf(s, usageInfo{Output: 9}, true)
		if p := s.perf.GetUntracked(); p.SumOutput != 12 || p.SumTime != 3*time.Second {
			t.Errorf("mean mixed token/time samples: %+v", p)
		}
		s.reply = replyMeasurement{Start: base.Add(time.Hour)}
		a.publishReplyPerf(s)
		a.clearLiveReply(s)
		if !s.perf.GetUntracked().Live.Start.IsZero() {
			t.Error("cancel/retry retained a live clock")
		}
	})
	screen.Settle()
}

func TestHistoryReplyPaceFromReportedDuration(t *testing.T) {
	p := historyPerf([]piMessage{
		{Role: "assistant", DurationMs: 2000, Usage: &piUsage{Input: 10, Output: 100, Total: 110}},
		{Role: "assistant", DurationMs: 1000, Usage: &piUsage{Input: 30, Output: 50, CacheRead: 30, Total: 110}},
	})
	if got := p.rate(); got != 50 {
		t.Errorf("history reply rate = %v, want 50 from reported tokens/duration", got)
	}
	if p.speed(true) != 0 || p.HasTTFT {
		t.Error("history invented first-output timing")
	}
	if rate, estimated := p.averageSpeed(false); rate != 50 || estimated {
		t.Errorf("history mean = %v/%v", rate, estimated)
	}
	if got := p.averageHit(); got < 42.85 || got > 42.86 {
		t.Errorf("cache hit = %v, want weighted 30/70", got)
	}
}

func TestSessionCountsExcludeSystemNotes(t *testing.T) {
	var turns, tools int
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		s := &session{turns: core.NewSignalFunc(cx, []turn{
			{ID: "user", Prompt: "hello", Status: chat.Completed, Tools: 2},
			{ID: "compaction", System: true, Status: chat.Completed},
		}, nil)}
		turns, tools = sessionCounts(s, sessionStats{})
		return core.View{}
	})
	screen.Settle()
	if turns != 1 || tools != 2 {
		t.Errorf("counts = %d turns / %d tools, want 1 / 2", turns, tools)
	}
}

func TestReplySpeedModeMigration(t *testing.T) {
	for _, value := range []string{"", "stream", "end-to-end", "broken"} {
		c := config{ReplySpeedMode: value}
		normalizeConfig(&c)
		want := value
		if value == "broken" {
			want = "stream"
		}
		if c.ReplySpeedMode != want {
			t.Errorf("normalize %q = %q, want %q", value, c.ReplySpeedMode, want)
		}
	}
}
