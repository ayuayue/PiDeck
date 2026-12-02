//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestPiSubagentsLiveNoticePreservesParentRun(t *testing.T) {
	a, screen, s := startNativeSurfaceApp(t)
	raw := json.RawMessage(`{"role":"custom","customType":"subagent-notify","content":"Background task completed\n\nFirst line\nSecond line","details":{"runs":[{"runId":"job-1","status":"completed"}]}}`)
	for _, tc := range []struct {
		name   string
		busy   bool
		status chat.Status
	}{
		{"idle", false, chat.Completed},
		{"running", true, chat.Running},
		{"starting", true, chat.Completed},
		{"stale-running", false, chat.Running},
	} {
		onNativeUI(t, screen, a, func() {
			s.runningSig.Set(tc.busy)
			s.turns.Set([]turn{{ID: "parent", Msgs: 1, Prompt: "Parent task", Status: tc.status, Steps: []turnStep{{ID: "dispatch", Tools: []toolRun{
				{CallID: "dispatch", Name: "subagent", Action: "子代理", Status: chat.Completed, Output: "Async: reviewer [job-1]"},
			}}}}})
			a.messageEnded(s, piEvent{Message: raw})
			if s.runningSig.GetUntracked() != tc.busy {
				t.Error("notice changed parent run signal")
			}
			var parent *turn
			notices := 0
			for _, tr := range s.turns.GetUntracked() {
				if !tr.System {
					if parent != nil {
						t.Error("notice started another parent turn")
					}
					copy := tr
					parent = &copy
				}
				for _, step := range tr.Steps {
					notices += len(step.Subagents)
					if len(step.Subagents) != 0 && !tr.System && !(tc.busy && tc.status == chat.Running) {
						t.Error("notice attached to inactive parent")
					}
				}
			}
			if parent == nil || parent.ID != "parent" || parent.Status != tc.status || notices != 1 {
				t.Errorf("parent = %+v, notices = %d", parent, notices)
			}
			if tc.busy && tc.status == chat.Running {
				a.messageEnded(s, piEvent{Message: json.RawMessage(`{"role":"assistant","content":[{"type":"thinking","thinking":"Continuing parent task"},{"type":"text","text":"Parent answer"}]}`)})
				seen := map[string]bool{}
				for _, step := range s.turns.GetUntracked()[0].Steps {
					if seen[step.ID] {
						t.Errorf("notification reused assistant step ID %s", step.ID)
					}
					seen[step.ID] = true
					if len(step.Subagents) != 0 && stepOf(s.turns.GetUntracked()[0], step.ID).Text != "Background task completed\n\nFirst line\nSecond line" {
						t.Error("later assistant message replaced notification content")
					}
				}
			}
			entries := a.sessionDelegations(s)
			if len(entries) != 1 || entries[0].state != "已完成" || entries[0].turnID != "parent" {
				t.Errorf("%s: live notice = %+v", tc.name, entries)
			}
		})
	}
}

func TestPiSubagentsDiscoveredSessionNavigationAndMultilineResult(t *testing.T) {
	a, screen, s := startNativeSurfaceApp(t)
	var child *session
	onNativeUI(t, screen, a, func() {
		ws := a.workspaceOf(s.WS)
		s.agentClosed = true
		s.File = filepath.Join(s.WS, "parent.jsonl")
		child = a.makeSession(sessionMeta{ID: "pi-subagent-child", Cwd: s.WS, Parent: s.File, Title: "Reviewer"}, s.Target)
		child.File = filepath.Join(s.WS, "reviewer.jsonl")
		child.loaded.Set(true)
		child.agentClosed = true
		ws.Sessions.Set([]*session{s, child})
		run := toolRun{CallID: "dispatch", Name: "subagent", Action: "子代理", Detail: "reviewer · Check changes", Status: chat.Completed, Output: "Async: reviewer [job-1]"}
		s.turns.Set([]turn{{ID: "source", Prompt: "Review changes", Status: chat.Completed, Tools: 1, Steps: []turnStep{
			{ID: "dispatch-step", Tools: []toolRun{run}},
			{ID: "notice-step", Note: "subagent-notify", Text: "Background task completed\n\nFirst line\nSecond line", Subagents: []piSubagentNotice{{RunID: "job-1", Status: "completed", SessionLabel: "Session file", SessionValue: child.File}}},
		}}})
		entries := a.sessionDelegations(s)
		if len(entries) != 1 || entries[0].child != child {
			t.Fatalf("child reference duplicated or unresolved: %+v", entries)
		}
	})
	screen.Press("id:composer-delegation-all")
	screen.WaitFor("id:delegate-history-toggle-dispatch", 5*time.Second)
	screen.Press("id:delegate-history-toggle-dispatch")
	screen.WaitFor("id:delegate-history-result-dispatch >> text:Second line", 5*time.Second)
	screen.Press("id:delegate-history-open-dispatch")
	onNativeUI(t, screen, a, func() {
		if a.activeID.GetUntracked() != child.ID {
			t.Error("history jump did not open discovered child")
		}
		a.selectSession(s)
		turns := s.turns.GetUntracked()
		turns[0].Steps[1].Subagents[0].SessionValue = filepath.Join(s.WS, "not-discovered.jsonl")
		s.turns.Set(append([]turn(nil), turns...))
		entries := a.sessionDelegations(s)
		for _, entry := range entries {
			if entry.CallID == "dispatch" && entry.child != nil {
				t.Error("unknown reference opened a session")
			}
		}
		s.turns.Update(func(ts []turn) []turn {
			ts[0].Steps[1].Subagents[0].SessionLabel = "Session"
			ts[0].Steps[1].Subagents[0].SessionValue = child.File
			return ts
		})
		for _, entry := range a.sessionDelegations(s) {
			if entry.CallID == "dispatch" && entry.child != nil {
				t.Error("non-file session label used as file reference")
			}
		}
	})
}
