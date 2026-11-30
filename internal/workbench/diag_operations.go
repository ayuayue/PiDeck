//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func (a *app) recordToast(kind ui.ToastType, title, detail string) {
	level := "info"
	switch kind {
	case ui.ToastError:
		level = "error"
	case ui.ToastWarning:
		level = "warn"
	}
	// Success/info descriptions can contain copied text or generated content.
	// Retain failure details for diagnosis, but never ordinary toast bodies.
	if level != "info" && detail != "" {
		a.logEvent(level, "notification", "", "%s：%s", title, detail)
		return
	}
	a.logEvent(level, "notification", "", "%s", title)
}

func (a *app) recordAppEvent(name string, ev appEvent) {
	var summary string
	switch name {
	case eventSessionCreated:
		summary = "创建会话"
	case eventSessionOpened:
		summary = "打开会话"
	case eventSessionDeleted:
		summary = "删除会话"
	case eventTurnStart:
		summary = "回合开始"
	case eventTurnDone:
		summary = "回合结束"
	default:
		return
	}
	id := ""
	if ev.Session != nil {
		id = ev.Session.ID
	}
	now := time.Now()
	if a.cx != nil {
		now = a.cx.Now()
	}
	detail, level := diagSessionDetails(ev.Session, name == eventTurnStart || name == eventTurnDone, now)
	if detail != "" {
		summary += " · " + detail
	}
	a.logEvent(level, "session", id, "%s", summary)
}

// Only operational fields are allowlisted. Titles, prompts, replies, tool
// arguments/output and agent error text may all contain conversation data.
func diagSessionDetails(s *session, includeTurn bool, now time.Time) (string, string) {
	if s == nil {
		return "", "info"
	}
	backend := "pi"
	if s.backend == "acp" {
		backend = "ACP"
	}
	parts := []string{apptext.T("后端：%s", backend)}
	model := ""
	if s.model != nil {
		m := s.model.GetUntracked()
		model = m.ID
		if m.Provider != "" && model != "" {
			model = m.Provider + "/" + model
		}
	}
	var latest *turn
	if s.turns != nil {
		turns := s.turns.GetUntracked()
		parts = append(parts, apptext.T("历史回合：%d", len(turns)))
		if includeTurn {
			for i := len(turns) - 1; i >= 0; i-- {
				if !turns[i].System {
					latest = &turns[i]
					break
				}
			}
		}
	}
	if latest != nil && latest.Model != "" {
		model = latest.Model
	}
	if model != "" {
		parts = append(parts, apptext.T("模型：%s", model))
	}
	level := "info"
	if latest != nil {
		status := apptext.T("运行中")
		switch latest.Status {
		case chat.Waiting:
			status = apptext.T("等待")
		case chat.Completed:
			status = apptext.T("已完成")
		case chat.Failed:
			status, level = apptext.T("失败"), "error"
		case chat.Cancelled:
			status, level = apptext.T("已取消"), "warn"
		}
		elapsed := "—"
		if !latest.Start.IsZero() {
			elapsed = latest.elapsed(now).Round(time.Millisecond).String()
		}
		parts = append(parts, apptext.T("状态 %s · 耗时 %s · 工具 %d · Token 输入 %d / 输出 %d / 缓存读取 %d",
			status, elapsed, latest.Tools, latest.Usage.Input, latest.Usage.Output, latest.Usage.CacheRead))
	}
	return strings.Join(parts, " · "), level
}

// recordACPCall deliberately has no protocol payload arguments. An agent can
// echo the user's prompt in an error, so only method, outcome and duration
// are recorded at this boundary.
func (a *app) recordACPCall(sessionID, method string, elapsed time.Duration, err error) {
	level, outcome := "info", "完成"
	if err != nil {
		level, outcome = "error", "失败"
	}
	a.logEvent(level, "acp", sessionID, "ACP %s %s · %s", method, outcome, elapsed.Round(time.Millisecond))
}

func (a *app) recordACPUpdate(sessionID string, u acpUpdate) {
	// Streaming text chunks are neither logged nor counted individually.
	switch u.Kind {
	case "tool_call", "tool_call_update":
		outcome := "unknown"
		switch u.Status {
		case "pending", "in_progress", "completed", "failed":
			outcome = u.Status
		}
		level := "info"
		if outcome == "failed" {
			level = "error"
		}
		a.logEvent(level, "acp", sessionID, "ACP %s · %s", u.Kind, outcome)
	case "plan", "current_mode_update", "config_option_update", "available_commands_update":
		a.logEvent("info", "acp", sessionID, "ACP %s", u.Kind)
	}
}
