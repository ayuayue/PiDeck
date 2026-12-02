//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func composerFocusFixture(t *testing.T) (*app, *nsgotest.App, *session) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	// Startup's credential probe must not run a real pi during the test.
	data, err := json.Marshal(config{Version: configVersion, Theme: "light", PiExecutable: filepath.Join(home, "missing-pi")})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), data, 0o600); err != nil {
		t.Fatal(err)
	}
	var a *app
	var s *session
	// The input is live without a project scan or speculative agent startup.
	t.Cleanup(sessionDraftWrites.Wait)
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		s = a.makeSession(sessionMeta{ID: "composer-focus", Title: "Composer focus"}, localTarget)
		s.agentClosed = true
		s.loaded.Set(true)
		s.turns.Set([]turn{{ID: "history", Prompt: "Earlier prompt", Final: "Earlier answer", Status: chat.Completed}})
		a.activeID.Set(s.ID)
		a.tabs.Set([]string{s.ID})
		return a.view()
	}, nsgotest.Size(1000, 720))
	t.Cleanup(a.closeDiag)
	screen.WaitFor("id:composer", 5*time.Second)
	return a, screen, s
}

func TestComposerKeepsFocusDuringToast(t *testing.T) {
	a, screen, s := composerFocusFixture(t)
	const editor = "id:composer"
	screen.Type(editor, "draft")
	screen.Select(editor, 4, 5)
	before := screen.Find(editor)
	if !before.Focused {
		t.Fatal("typing did not focus the composer")
	}

	onNativeUI(t, screen, a, func() {
		a.toastAction(ui.ToastInfo, "待确认", "Agent 正在等待你的回答或确认。", "打开会话", func() {})
	})
	screen.WaitFor("id:toast-copy", 5*time.Second)
	if after := screen.Find(editor); after.ID != before.ID || !after.Focused {
		t.Fatalf("showing a toast changed the focused composer from %v to %v (focused %v)", before.ID, after.ID, after.Focused)
	}
	screen.Key("Backspace")
	screen.WaitUntil(5*time.Second, func() bool { return s.draft.GetUntracked() == "draf" })

	screen.Advance(7 * time.Second)
	screen.WaitForGone("id:toast-copy", 5*time.Second)
	if after := screen.Find(editor); after.ID != before.ID || !after.Focused {
		t.Fatalf("dismissing a toast changed the focused composer from %v to %v (focused %v)", before.ID, after.ID, after.Focused)
	}
	screen.Key("Backspace")
	screen.WaitUntil(5*time.Second, func() bool { return s.draft.GetUntracked() == "dra" })
}

func TestComposerKeepsFocusAcrossAppearanceChange(t *testing.T) {
	a, screen, s := composerFocusFixture(t)
	onNativeUI(t, screen, a, func() {
		a.setLook("system", "")
		a.cx.SetAppearance(core.AppearanceLight)
	})
	const editor = "id:composer"
	screen.Type(editor, "draft")
	screen.Select(editor, 4, 5)
	before := screen.Find(editor)
	if !before.Focused {
		t.Fatal("typing did not focus the composer")
	}

	onNativeUI(t, screen, a, func() { a.cx.SetAppearance(core.AppearanceDark) })
	if after := screen.Find(editor); after.ID != before.ID || !after.Focused {
		t.Fatalf("changing appearance changed the focused composer from %v to %v (focused %v)", before.ID, after.ID, after.Focused)
	}
	screen.Key("Backspace")
	screen.WaitUntil(5*time.Second, func() bool { return s.draft.GetUntracked() == "draf" })
}

func TestComposerKeepsFocusDuringAgentAsk(t *testing.T) {
	a, screen, s := composerFocusFixture(t)
	const editor = "id:composer"
	screen.Type(editor, "draft")
	screen.Select(editor, 4, 5)
	before := screen.Find(editor)

	onNativeUI(t, screen, a, func() {
		a.enqueueAsk(s, &extensionAsk{ID: "ask-while-typing", Method: remotewire.AskMethodBatch,
			Questions: []askQuestion{{ID: "note", Type: askInput, Question: "写一句备注"}}})
	})
	screen.WaitFor("id:ask-text", 5*time.Second)
	if !screen.Exists(editor) {
		t.Fatal("the agent question unmounted the composer")
	}
	if after := screen.Find(editor); after.ID != before.ID || !after.Focused {
		t.Fatalf("the agent question changed the focused composer from %v to %v (focused %v)", before.ID, after.ID, after.Focused)
	}
	screen.Key("Backspace")
	screen.WaitUntil(5*time.Second, func() bool { return s.draft.GetUntracked() == "draf" })
	screen.Key("Return")
	if got := s.draft.GetUntracked(); got != "draf" || !screen.Exists("id:ask-card") {
		t.Fatalf("Return while waiting for an answer changed the draft to %q or closed the question", got)
	}

	screen.Type("id:ask-text", "answer")
	screen.Press("id:ask-text-submit")
	screen.WaitForGone("id:ask-card", 5*time.Second)
	if after := screen.Find(editor); after.ID != before.ID || after.Text != "draf" {
		t.Fatalf("answering reset the composer: id=%v text=%q", after.ID, after.Text)
	}
}

func TestComposerKeepsFocusWhenPlanStepCompletes(t *testing.T) {
	a, screen, s := composerFocusFixture(t)
	const editor = "id:composer"
	screen.Type(editor, "draft")
	screen.Select(editor, 4, 5)
	before := screen.Find(editor)

	onNativeUI(t, screen, a, func() {
		a.cfg.NotifyOnWaiting = false
		background := a.makeSession(sessionMeta{ID: "background-plan", Cwd: s.WS}, s.Target)
		background.planSteps, background.planActive = []string{"first step", "second step"}, true
		a.onPlanTurn(appEvent{Session: background, Data: map[string]string{"status": "completed"}})
	})
	if screen.Exists("id:plan-ask") {
		t.Fatal("a background plan opened a confirmation in the active session")
	}
	if after := screen.Find(editor); after.ID != before.ID || !after.Focused {
		t.Fatalf("background plan completion changed the focused composer from %v to %v (focused %v)", before.ID, after.ID, after.Focused)
	}

	onNativeUI(t, screen, a, func() {
		s.planSteps, s.planActive = []string{"first step", "second step"}, true
		a.onPlanTurn(appEvent{Session: s, Data: map[string]string{"status": "completed"}})
	})
	screen.WaitFor("id:plan-continue", 5*time.Second)
	if screen.Exists("role:dialog") {
		t.Fatal("plan completion opened a modal dialog")
	}
	if after := screen.Find(editor); after.ID != before.ID || !after.Focused {
		t.Fatalf("plan completion changed the focused composer from %v to %v (focused %v)", before.ID, after.ID, after.Focused)
	}
	screen.Key("Backspace")
	screen.WaitUntil(5*time.Second, func() bool { return s.draft.GetUntracked() == "draf" })
	screen.Key("Return")
	if got := s.draft.GetUntracked(); got != "draf" {
		t.Fatalf("Return while waiting for plan confirmation changed the draft to %q", got)
	}

	screen.Press("id:plan-stop")
	screen.WaitForGone("id:plan-continue", 5*time.Second)
	if s.planActive {
		t.Fatal("stopping the plan left it active")
	}
	if !screen.Enabled("id:composer-send") {
		t.Fatal("stopping the plan did not enable draft submission")
	}
}

func TestComposerClearsPlanConfirmationWhenAgentStops(t *testing.T) {
	a, screen, s := composerFocusFixture(t)
	screen.Type("id:composer", "draft")
	onNativeUI(t, screen, a, func() {
		s.planSteps, s.planActive = []string{"first step", "second step"}, true
		a.onPlanTurn(appEvent{Session: s, Data: map[string]string{"status": "completed"}})
	})
	screen.WaitFor("id:plan-continue", 5*time.Second)
	if screen.Enabled("id:composer-send") {
		t.Fatal("draft submission was enabled while the plan waited for confirmation")
	}

	onNativeUI(t, screen, a, func() { a.stopSessionAgent(s, false) })
	screen.WaitForGone("id:plan-continue", 5*time.Second)
	screen.WaitUntil(5*time.Second, func() bool { return screen.Enabled("id:composer-send") })
}
