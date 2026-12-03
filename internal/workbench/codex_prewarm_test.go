//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestCodexUnusedPrewarmCanSendAfterRetirement(t *testing.T) {
	for _, action := range []string{"clear", "expire", "restart"} {
		t.Run(action, func(t *testing.T) {
			a, screen, session := startSessionLifecycleApp(t)
			installCodexFixture(t)
			t.Setenv("PIDECK_CODEX_MISSING_ROLLOUT", "thread-1")
			t.Cleanup(closeAllACP)
			onNativeUI(t, screen, a, func() {
				session.turns.Set(nil)
				session.draft.Set("")
				a.cfg.TrustedProjects = []string{trustKey(a.workspaceFor(session.Target, session.WS))}
				preset := nativeCodexPreset()
				a.chooseSessionAgent(session, &preset)
				session.codexLaunch = codexLaunchSettings{model: "example", effort: "high", readOnly: true}
				session.draft.Set("hello")
				a.scheduleSessionPrewarm(session)
			})
			screen.Advance(sessionPrewarmDelay)
			screen.WaitUntil(10*time.Second, func() bool { return session.acp != nil && session.readySig.GetUntracked() })
			process := session.acp
			if !session.prewarming || session.acpSID != "thread-1" {
				t.Fatal("typing did not prewarm an unused Codex thread")
			}
			switch action {
			case "clear":
				onNativeUI(t, screen, a, func() { session.draft.Set(""); a.scheduleSessionPrewarm(session) })
			case "expire":
				screen.Advance(sessionPrewarmTTL)
			case "restart":
				onNativeUI(t, screen, a, func() { a.restartAgent(session) })
			}
			screen.WaitUntil(10*time.Second, func() bool { return !session.agentStopping })
			if action == "restart" {
				screen.WaitUntil(10*time.Second, func() bool { return !session.starting })
			}
			select {
			case <-process.exited:
			default:
				t.Fatal("retirement left the old Codex process running")
			}
			onNativeUI(t, screen, a, func() { a.submitTurn(session, "hello", nil, false) })
			screen.WaitUntil(10*time.Second, func() bool { return !session.busyNow() && !session.starting })
			turns := session.turns.GetUntracked()
			if len(turns) != 1 || turns[0].Status != chat.Completed || turns[0].Final != "hello back" {
				t.Fatalf("first prompt after %s: turns=%+v, notice=%q", action, turns, session.notice.GetUntracked())
			}
		})
	}
}

func TestCodexMissingHistoryDoesNotCreateReplacementThread(t *testing.T) {
	for _, native := range []bool{false, true} {
		name := "local-history"
		if native {
			name = "native-history"
		}
		t.Run(name, func(t *testing.T) {
			a, screen, session := startSessionLifecycleApp(t)
			installCodexFixture(t)
			t.Setenv("PIDECK_CODEX_MISSING_ROLLOUT", "thread-1")
			t.Cleanup(closeAllACP)
			onNativeUI(t, screen, a, func() {
				if native {
					session = a.blankSession(nativeAgentSessionPrefix+"missing-codex", a.workspaceFor(session.Target, session.WS), "History")
					session.turns.Set(nil)
				} else {
					session.turns.Set([]turn{{ID: "old", Prompt: "keep question", Final: "keep answer", Status: chat.Completed}})
				}
				a.cfg.TrustedProjects = []string{trustKey(a.workspaceFor(session.Target, session.WS))}
				session.backend, session.acpPreset, session.acpSID = "acp", codexNativeID, "thread-1"
				a.ensureEngine(session, nil)
			})
			screen.WaitUntil(10*time.Second, func() bool { return !session.starting })
			if session.acp != nil || session.acpSID != "thread-1" || session.status.GetUntracked() != statusFailed ||
				!strings.Contains(session.notice.GetUntracked(), "no rollout found") {
				t.Fatalf("missing history was replaced: sid=%q, status=%v, notice=%q", session.acpSID, session.status.GetUntracked(), session.notice.GetUntracked())
			}
			if !native {
				turns := session.turns.GetUntracked()
				if len(turns) != 1 || turns[0].Prompt != "keep question" || turns[0].Final != "keep answer" {
					t.Fatalf("resume failure changed existing history: %+v", turns)
				}
			}
		})
	}
}
