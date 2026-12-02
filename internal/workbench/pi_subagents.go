//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"github.com/nsgo-dev/nsgo/ui/chat"

	"example.com/pideck/internal/apptext"
)

// piSubagentInfo retains only correlation and session references, never the
// child message arrays embedded in foreground results.
type piSubagentInfo struct {
	Mode        string `json:"mode,omitempty"`
	RunID       string `json:"runId,omitempty"`
	AsyncID     string `json:"asyncId,omitempty"`
	NotLaunched bool   `json:"notLaunched,omitempty"`
	Results     []struct {
		SessionFile string `json:"sessionFile,omitempty"`
	} `json:"results,omitempty"`
}

type piSubagentNotice struct {
	RunID        string `json:"runId"`
	Status       string `json:"status"`
	SessionLabel string `json:"sessionLabel,omitempty"`
	SessionValue string `json:"sessionValue,omitempty"`
}

var piSubagentAsyncID = regexp.MustCompile(`(?m)^Async[^\n]*\s\[([A-Za-z0-9_-]{1,128})\]\s*$`)
var piSubagentID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

func piSubagentState(status string) string {
	switch status {
	case "completed":
		return "已完成"
	case "failed":
		return "失败"
	case "stopped":
		return "已停止"
	case "paused":
		return "等待中"
	}
	return ""
}

func piSubagentNotices(msg piMessage) []piSubagentNotice {
	if msg.Role != "custom" || msg.CustomType != "subagent-notify" {
		return nil
	}
	var details struct {
		Runs []piSubagentNotice `json:"runs"`
	}
	if json.Unmarshal(msg.Details, &details) != nil {
		return nil
	}
	out := details.Runs[:0]
	for _, run := range details.Runs {
		if piSubagentID.MatchString(run.RunID) && piSubagentState(run.Status) != "" {
			out = append(out, run)
		}
	}
	return out
}

func (r toolRun) subagentID() string {
	if r.Name == "subagent" {
		if r.Subagent != nil && piSubagentID.MatchString(r.Subagent.AsyncID) {
			return r.Subagent.AsyncID
		}
		if match := piSubagentAsyncID.FindStringSubmatch(r.Output); len(match) == 2 {
			return match[1]
		}
		if !strings.Contains(r.Output, "The async run is detached") {
			return ""
		}
	}
	return delegateID(r.Output)
}

func (r toolRun) subagentSession() string {
	if r.Name == "subagent" && r.Subagent != nil && len(r.Subagent.Results) == 1 {
		return r.Subagent.Results[0].SessionFile
	}
	return ""
}

func (n piSubagentNotice) sessionFile() string {
	if strings.EqualFold(n.SessionLabel, "session file") {
		return n.SessionValue
	}
	return ""
}

// applyPiSubagentNotice keeps the backend's custom message as a note, without
// starting a parent turn merely because detached work finished.
func (a *app) applyPiSubagentNotice(s *session, msg piMessage) bool {
	notices := piSubagentNotices(msg)
	if len(notices) == 0 {
		return false
	}
	if s.busyNow() {
		attached := false
		s.turns.Update(func(ts []turn) []turn {
			for i := len(ts) - 1; i >= 0; i-- {
				if ts[i].System || !ts[i].running() {
					continue
				}
				ts[i].Steps = append(ts[i].Steps, turnStep{ID: fmt.Sprintf("%s-notice-%d", ts[i].ID, len(ts[i].Steps)), Note: apptext.T("子代理与工作流"), Text: msg.text(), Subagents: notices})
				attached = true
				break
			}
			return ts
		})
		if attached {
			return true
		}
	}
	kind := "subagent-notify-" + notices[0].RunID
	a.addNote(s, kind, apptext.T("子代理与工作流"), msg.text(), chat.Completed)
	s.turns.Update(func(ts []turn) []turn {
		prefix := "note-" + kind
		for i := len(ts) - 1; i >= 0; i-- {
			if ts[i].System && (ts[i].ID == prefix || strings.HasPrefix(ts[i].ID, prefix+"-")) && len(ts[i].Steps) > 0 {
				ts[i].Steps[0].Subagents = append([]piSubagentNotice(nil), notices...)
				break
			}
		}
		return ts
	})
	return true
}
