//go:build !js && !android && !ios

package workbench

import (
	"time"

	"github.com/nsgo-dev/nsgo/ui/chat"
)

// applyACPUpdate folds one session/update into the running turn.
func (a *app) applyACPUpdate(s *session, u acpUpdate) {
	if s.acpSID != "" && u.SessionID != "" && u.SessionID != s.acpSID {
		return
	}
	if s.acpTurnID != "" {
		s.acpProgress = a.cx.Now()
	}
	switch u.Kind {
	case "config_option_update":
		s.acpOptions.Set(u.Options)
		if value, ok := acpModeFromOptions(u.Options, s.acpModes.GetUntracked()); ok {
			s.acpMode.Set(value)
		}
		return
	case "current_mode_update":
		s.acpMode.Set(u.Mode)
		return
	case "available_commands_update":
		s.acpCommands.Set(u.Commands)
		return
	case "usage_update":
		previous := s.stats.GetUntracked()
		wasHigh := acpContextAboveThreshold(previous.ContextTokens, previous.ContextWindow)
		next, ok := updateACPContextUsage(previous, u.UsageUsed, u.UsageSize)
		if !ok {
			return
		}
		s.stats.Set(next)
		if s.acp != nil {
			if acpContextAboveThreshold(next.ContextTokens, next.ContextWindow) {
				if !wasHigh {
					s.acp.autoCompactPending.Store(true)
				}
			} else {
				s.acp.autoCompactPending.Store(false)
			}
		}
		return
	}
	if u.SuppressContent || s.acpTurnID == "" {
		return
	}
	switch u.Kind {
	case "agent_message_chunk", "agent_thought_chunk":
		if u.Text == "" {
			return
		}
		phase := phaseThinkingACP
		s.mu.Lock()
		if u.Kind == "agent_message_chunk" {
			s.acpText.WriteString(u.Text)
			phase = phaseReplyingACP
		} else {
			s.acpThink.WriteString(u.Text)
		}
		due := !s.acpFlushDue
		s.acpFlushDue = true
		s.mu.Unlock()
		s.phase.Set(phase)
		if due {
			a.cx.AfterFunc(40*time.Millisecond, func() { a.flushACP(s) })
		}
	case "tool_call":
		// ACP sends text and tool events as separate updates. Flush text
		// first so a reply that preceded this call stays before it.
		a.flushACP(s)
		s.phase.Set(phaseIdle)
		run := acpToolRun(u, chat.Running)
		if run.Action == "" {
			run.Action = "工具"
		}
		a.updateACPTool(s, run, true)
	case "tool_call_update":
		status := chat.Running
		switch u.Status {
		case "completed", "success":
			status = chat.Completed
		case "failed", "error":
			status = chat.Failed
		case "cancelled":
			status = chat.Cancelled
		}
		if status == chat.Running {
			s.phase.Set(phaseIdle)
		}
		a.updateACPTool(s, acpToolRun(u, status), false)
	}
}
