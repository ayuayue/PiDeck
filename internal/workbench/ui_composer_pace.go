//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

func replySpeedMode(value string) string {
	if value == "end-to-end" {
		return value
	}
	return "stream"
}

func (a *app) streamSpeed() bool {
	return a.replySpeedMode == nil || a.replySpeedMode.Get() != "end-to-end"
}

func (a *app) setReplySpeedMode(value string) {
	value = replySpeedMode(value)
	a.replySpeedMode.Set(value)
	a.cfg.ReplySpeedMode = value
	if a.st != nil {
		a.st.change(func(c *config) { c.ReplySpeedMode = value })
		a.saveConfigAsync()
	}
}

func (a *app) replySpeedPicker() core.Node {
	return ui.Select[string]{Label: apptext.T("速度计时方式"), TestID: "reply-speed-mode",
		Value: func() string {
			if a.streamSpeed() {
				return "stream"
			}
			return "end-to-end"
		}, OnChange: a.setReplySpeedMode,
		Options: []ui.Option[string]{
			{Value: "stream", Label: apptext.T("流式（首输出到回复结束）")},
			{Value: "end-to-end", Label: apptext.T("端到端（请求到回复结束）")},
		}, Style: core.Style{Width: core.Pct(100)}}
}

func paceRate(rate float64, estimated bool) string {
	if rate <= 0 {
		return apptext.T("未测量")
	}
	value := fmt.Sprintf("%.0f tok/s", rate)
	if estimated {
		value = "≈" + value
	}
	return value
}

func (a *app) composerReplyGroup(s *session, perf replyPerf) (string, bool) {
	now := a.cx.Now()
	if a.clock != nil && !perf.Live.Start.IsZero() {
		a.clock.Get()
	}
	stream := a.streamSpeed()
	last := perf.current(now)
	took := last.Total
	if took <= 0 && !perf.HasReplySpeed {
		return "", false
	}
	mean, estimated := perf.averageSpeed(stream)
	label := apptext.T("流式")
	if !stream {
		label = apptext.T("端到端")
	}
	return apptext.T("回复 %s · %s %s · 均速 %s", paceDuration(took), label,
		paceRate(last.speed(stream), last.Estimated), paceRate(mean, estimated)), true
}

func latestTurnTime(s *session, now time.Time) time.Duration {
	ts := s.turns.Get()
	for i := len(ts) - 1; i >= 0; i-- {
		t := ts[i]
		if !t.System && !t.Start.IsZero() {
			return t.elapsed(now)
		}
	}
	return 0
}
