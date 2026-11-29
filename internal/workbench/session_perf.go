//go:build !js && !android && !ios

package workbench

import (
	"math"
	"time"
)

// replyMeasurement belongs to the UI goroutine. Arrival times are captured
// before posting events, so rendering and the 40ms text buffer do not time pi.
type replyMeasurement struct {
	Start, First, FirstText, End time.Time
	Deltas                       int
	Output                       int
	Estimate                     float64
	Reported                     bool
}

func (r replyMeasurement) tokens() (int, bool) {
	if r.Reported {
		return r.Output, false
	}
	return int(math.Ceil(r.Estimate)), true
}

// replyPerf holds the last completed model request and the live request,
// separately. Tool execution and earlier replies are never mixed into it.
type replyPerf struct {
	TTFT, Total, Stream           time.Duration
	Deltas                        int
	SumOutput, StreamOutput       int
	SumTime, StreamTime           time.Duration
	SumEstimated, StreamEstimated bool
	Output                        int
	Estimated                     bool
	LastPrompt                    int
	HitLast                       float64
	HitSum                        float64
	HitCount                      int
	HitRead                       int
	HitPrompt                     int
	HasHit                        bool
	HasTTFT                       bool
	HasReplySpeed                 bool
	Live                          replyMeasurement
}

func (p replyPerf) rate() float64 { return p.speed(false) }

func (p replyPerf) current(now time.Time) replyPerf {
	if p.Live.Start.IsZero() {
		return p
	}
	r := p.Live
	r.End = now
	p.measure(r)
	return p
}

func (p *replyPerf) measure(r replyMeasurement) {
	p.Total, p.TTFT, p.Stream = 0, 0, 0
	first := r.FirstText
	if first.IsZero() {
		first = r.First
	}
	p.HasTTFT, p.HasReplySpeed = !first.IsZero(), !r.Start.IsZero()
	if p.HasReplySpeed {
		p.Total = max(time.Duration(0), r.End.Sub(r.Start))
	}
	if p.HasTTFT {
		p.TTFT = max(time.Duration(0), first.Sub(r.Start))
	}
	if !r.First.IsZero() {
		p.Stream = max(time.Duration(0), r.End.Sub(r.First))
	}
	p.Deltas = r.Deltas
	p.Output, p.Estimated = r.tokens()
}

func (p replyPerf) averageSpeed(stream bool) (float64, bool) {
	if stream && p.StreamTime > 0 {
		return float64(p.StreamOutput) / p.StreamTime.Seconds(), p.StreamEstimated
	}
	if !stream && p.SumTime > 0 {
		return float64(p.SumOutput) / p.SumTime.Seconds(), p.SumEstimated
	}
	return 0, false
}

func (p replyPerf) speed(stream bool) float64 {
	d := p.Total
	if stream {
		if p.Stream <= 0 || p.Stream < 200*time.Millisecond || (p.Deltas > 0 && float64(p.Output)/float64(p.Deltas) > 50) {
			return 0
		}
		d = p.Stream
	}
	if !p.HasReplySpeed || d <= 0 || p.Output <= 0 {
		return 0
	}
	return float64(p.Output) / d.Seconds()
}

func (p replyPerf) averageHit() float64 {
	if p.HitPrompt > 0 {
		return float64(p.HitRead) * 100 / float64(p.HitPrompt)
	}
	if p.HitCount <= 0 {
		return -1
	}
	return p.HitSum / float64(p.HitCount)
}

func cacheHitShare(u usageInfo) float64 {
	total := u.Input + u.CacheRead + u.CacheWrite
	if total <= 0 {
		return -1
	}
	return float64(u.CacheRead) * 100 / float64(total)
}

func messageUsage(m piMessage) usageInfo {
	if m.Usage == nil {
		return usageInfo{}
	}
	return usageInfo{Input: m.Usage.Input, Output: m.Usage.Output, CacheRead: m.Usage.CacheRead,
		CacheWrite: m.Usage.CacheWrite, Total: m.Usage.Total, Cost: m.Usage.Cost.Total}
}

func (p *replyPerf) noteUsage(u usageInfo) {
	// The current context contains the last prompt plus its generated reply;
	// session-wide cumulative usage cannot stand in for that window.
	if total := u.Input + u.CacheRead + u.CacheWrite + u.Output; total > 0 {
		p.LastPrompt = total
	}
	if hit := cacheHitShare(u); hit >= 0 {
		p.HitLast, p.HasHit = hit, true
		p.HitSum += hit
		p.HitCount++
		p.HitRead += u.CacheRead
		p.HitPrompt += u.Input + u.CacheRead + u.CacheWrite
	}
}

// Persisted durationMs can recover end-to-end pace, never first-token timing.
func historyPerf(msgs []piMessage) replyPerf {
	var p replyPerf
	for _, m := range msgs {
		if m.Role != "assistant" {
			continue
		}
		u := messageUsage(m)
		p.noteUsage(u)
		p.Total, p.Output = time.Duration(m.DurationMs)*time.Millisecond, u.Output
		p.HasReplySpeed = p.Total > 0 && m.Usage != nil
		if p.HasReplySpeed && u.Output > 0 {
			p.SumOutput += u.Output
			p.SumTime += p.Total
		}
	}
	return p
}

func (a *app) publishHistoryPerf(s *session, msgs []piMessage) {
	if s == nil || len(msgs) == 0 {
		return
	}
	hist := historyPerf(msgs)
	s.perf.Update(func(old replyPerf) replyPerf {
		if hist.HasHit {
			old.HitLast, old.HasHit, old.HitSum, old.HitCount = hist.HitLast, true, hist.HitSum, hist.HitCount
			old.HitRead, old.HitPrompt = hist.HitRead, hist.HitPrompt
		}
		if old.LastPrompt == 0 {
			old.LastPrompt = hist.LastPrompt
		}
		if old.SumTime == 0 {
			old.SumTime, old.SumOutput = hist.SumTime, hist.SumOutput
		}
		if !old.HasReplySpeed && hist.HasReplySpeed {
			old.Total, old.Output, old.HasReplySpeed = hist.Total, hist.Output, true
		}
		return old
	})
}

func (a *app) noteReplyPerf(s *session, usage usageInfo, reported bool) {
	r := s.reply
	if r.End.IsZero() {
		r.End = a.cx.Now()
	}
	if reported && (usage.Output > 0 || r.Estimate == 0) {
		r.Output, r.Reported = usage.Output, true
	}
	s.reply = replyMeasurement{}
	s.perf.Update(func(p replyPerf) replyPerf {
		p.Live = replyMeasurement{}
		p.measure(r)
		if p.rate() > 0 {
			p.SumOutput += p.Output
			p.SumTime += p.Total
			p.SumEstimated = p.SumEstimated || p.Estimated
		}
		if p.speed(true) > 0 {
			p.StreamOutput += p.Output
			p.StreamTime += p.Stream
			p.StreamEstimated = p.StreamEstimated || p.Estimated
		}
		p.noteUsage(usage)
		return p
	})
}

// The wire reports cumulative usage, not per-delta increments. Some providers
// report zero until message_end; only those use an explicitly marked estimate.
func (a *app) observeReplyDelta(s *session, ev piEvent, arrived time.Time) {
	if s.reply.Start.IsZero() {
		return
	}
	e := ev.AssistantMessageEvent
	if e != nil && (e.Type == "text_delta" || e.Type == "thinking_delta" || e.Type == "toolcall_delta") && e.Delta != "" {
		s.reply.Deltas++
		if e.Type == "text_delta" && s.reply.FirstText.IsZero() {
			s.reply.FirstText = arrived
		}
		if s.reply.First.IsZero() {
			s.reply.First = arrived
		}
		for _, r := range e.Delta {
			switch {
			case r >= 0x2E80 && r <= 0x9FFF, r >= 0xF900 && r <= 0xFAFF, r >= 0xFF00 && r <= 0xFFEF:
				s.reply.Estimate++
			case r == ' ' || r == '\n' || r == '\t' || r == '\r':
			default:
				s.reply.Estimate += 0.25
			}
		}
	}
	if ev.Usage != nil && ev.Usage.Output > 0 {
		s.reply.Output, s.reply.Reported = ev.Usage.Output, true
	}
}

func (a *app) publishReplyPerf(s *session) {
	if !s.reply.Start.IsZero() {
		s.perf.Update(func(p replyPerf) replyPerf { p.Live = s.reply; return p })
	}
}

func (a *app) clearLiveReply(s *session) {
	s.reply = replyMeasurement{}
	if s.perf != nil {
		s.perf.Update(func(p replyPerf) replyPerf { p.Live = replyMeasurement{}; return p })
	}
}

func eventArrival(ev piEvent, fallback time.Time) time.Time {
	if !ev.arrived.IsZero() {
		return ev.arrived
	}
	return fallback
}
