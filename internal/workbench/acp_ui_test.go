//go:build !js && !android && !ios

package workbench

// Checks the ACP preset picker, the mode picker on the badge and the
// per-turn change summary.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// TestACPPicker opens the picker without starting an agent.
func TestACPPicker(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	home := editorWorkspace(t)
	workspace := editorWorkspace(t)
	if err := os.WriteFile(filepath.Join(workspace, "note.txt"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PIDECK_V2_HOME", home)
	app := openApp(t, workspace, 1280, 860)
	app.Press("id:rail-palette")
	app.WaitFor("text:新建 ACP 会话（选择预设）…", 5*time.Second)
	app.Press("text:新建 ACP 会话（选择预设）…")
	app.WaitFor("id:acp-dialog", 5*time.Second)
	app.WaitFor("id:acp-preset-claude", 5*time.Second)
	app.Key("escape")
	app.WaitForGone("id:acp-dialog", 5*time.Second)
}

// fakeACPApp starts an app over a project with one fake ACP preset and
// two files, the fake agent answering in UI mode.
func fakeACPApp(t *testing.T, size ...core.Points) *nsgotest.App {
	t.Helper()
	home := editorWorkspace(t)
	workspace := editorWorkspace(t)
	for name, text := range map[string]string{"note.txt": "hello", "changed.txt": "EDITED-CONTENT"} {
		if err := os.WriteFile(filepath.Join(workspace, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	dir := filepath.Join(home, "acp")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	preset, err := json.Marshal(map[string]any{"presets": []map[string]any{{
		"id": "fake", "name": "Fake Agent", "command": os.Args[0],
		"args": []string{"-test.run=TestFakeACPAgent"},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "fake.json"), preset, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_FAKE_ACP", "1")
	t.Setenv("PIDECK_FAKE_ACP_UI", "1")
	t.Cleanup(closeAllACP)
	w, h := core.Points(1280), core.Points(860)
	if len(size) == 2 {
		w, h = size[0], size[1]
	}
	return openApp(t, workspace, w, h)
}

// newFakeACPSession picks the fake preset and sends one prompt.
func newFakeACPSession(t *testing.T, app *nsgotest.App) {
	t.Helper()
	app.Press("id:rail-palette")
	app.WaitFor("text:新建 ACP 会话（选择预设）…", 5*time.Second)
	app.Press("text:新建 ACP 会话（选择预设）…")
	app.WaitFor("id:acp-preset-fake", 5*time.Second)
	app.Press("id:acp-preset-fake")
	app.WaitFor("id:composer", 10*time.Second)
	app.Type("id:composer", "hi")
	app.Press("role:button 发送")
}

// TestACPModePicker switches modes from the composer badge, against a fake
// agent that advertises two.
func TestACPModePicker(t *testing.T) {
	if testing.Short() || nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	app := fakeACPApp(t)
	newFakeACPSession(t, app)
	waitApp(app, "id:acp-mode-badge", 60*time.Second)
	// The badge and its menu can still be settling under load; try again.
	for i := 0; i < 4; i++ {
		app.Press("id:acp-mode-badge")
		if waitQuiet(app, "id:acp-mode-code", 2*time.Second) {
			app.Press("id:acp-mode-code")
		}
		if waitQuiet(app, `text:"Fake Agent · Code"`, 2*time.Second) {
			break
		}
	}
	waitApp(app, `text:"Fake Agent · Code"`, 10*time.Second)
}

// TestACPPanelSwitch flips the agent's own approvals switch and checks the
// choice is remembered for the preset.
func TestACPPanelSwitch(t *testing.T) {
	if testing.Short() || nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	app := fakeACPApp(t)
	newFakeACPSession(t, app)
	waitApp(app, "id:acp-mode-badge", 60*time.Second)
	// The badge and its menu can still be settling under load; try again.
	for i := 0; i < 4; i++ {
		app.Press("id:acp-mode-badge")
		if waitQuiet(app, "id:acp-option-auto_approve", 2*time.Second) {
			break
		}
	}
	app.Press("id:acp-option-auto_approve")
	// The choice is written to config.json for this preset, which only
	// happens once the agent accepted it — a bare boolean is rejected.
	path := filepath.Join(os.Getenv("PIDECK_V2_HOME"), "config.json")
	app.WaitUntil(10*time.Second, func() bool {
		raw, err := os.ReadFile(path)
		return err == nil && strings.Contains(string(raw), `"auto_approve": "true"`)
	})
}

// TestACPPermissionCardAnswers checks a permission request shows its
// options and answers the agent, naming the tool the request is about.
func TestACPPermissionCardAnswers(t *testing.T) {
	if testing.Short() || nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	t.Setenv("PIDECK_FAKE_ACP_PERMISSION", "1")
	app := fakeACPApp(t)
	newFakeACPSession(t, app)
	waitApp(app, "id:ask-card", 20*time.Second)
	waitApp(app, "text:工具权限：编辑 changed.txt", 10*time.Second)
	waitApp(app, "id:ask-option-allow", 10*time.Second)
	if len(app.Query("id:ask-option-reject")) == 0 {
		t.Fatal("the permission card is missing the reject option")
	}
	app.Press("id:ask-option-allow")
	waitApp(app, "text:hello", 20*time.Second)
	app.WaitForGone("id:ask-card", 10*time.Second)
}

// TestACPModelChipShowsChoice switches the ACP model from the composer
// chip and checks the chip carries the new name.
func TestACPModelChipShowsChoice(t *testing.T) {
	if testing.Short() || nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	app := fakeACPApp(t)
	newFakeACPSession(t, app)
	waitApp(app, "id:acp-model-chip", 60*time.Second)
	waitApp(app, "text:hello", 20*time.Second)
	for i := 0; i < 4; i++ {
		app.Press("id:acp-model-chip")
		if waitQuiet(app, "id:acp-option-model-opus", 2*time.Second) {
			break
		}
	}
	app.Press("id:acp-option-model-opus")
	app.WaitUntil(10*time.Second, func() bool {
		v := app.Find("id:acp-model-chip")
		return v != nil && viewHasText(v, "Opus")
	})
}

// TestACPThinkingChipShowsChoice switches the ACP thinking level from its
// chip, against a fake agent that advertises the option.
func TestACPThinkingChipShowsChoice(t *testing.T) {
	if testing.Short() || nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	t.Setenv("PIDECK_FAKE_ACP_RICH", "1")
	app := fakeACPApp(t)
	newFakeACPSession(t, app)
	waitApp(app, "id:acp-think-chip", 60*time.Second)
	waitApp(app, "text:hello", 20*time.Second)
	for i := 0; i < 4; i++ {
		app.Press("id:acp-think-chip")
		if waitQuiet(app, "id:acp-option-thought_level-high", 2*time.Second) {
			break
		}
	}
	app.Press("id:acp-option-thought_level-high")
	app.WaitUntil(10*time.Second, func() bool {
		v := app.Find("id:acp-think-chip")
		return v != nil && viewHasText(v, "High")
	})
}

// TestACPPanelIsBounded checks the agent panel stays a card and leaves the
// model to its own chip, instead of growing into one screen-tall list.
func TestACPPanelIsBounded(t *testing.T) {
	if testing.Short() || nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	app := fakeACPApp(t)
	newFakeACPSession(t, app)
	waitApp(app, "id:acp-mode-badge", 60*time.Second)
	for i := 0; i < 4; i++ {
		app.Press("id:acp-mode-badge")
		if waitQuiet(app, "id:acp-info-panel", 2*time.Second) {
			break
		}
	}
	panel := app.Find("id:acp-info-panel")
	if panel == nil {
		t.Fatal("the ACP panel did not open")
	}
	if b := panel.Bounds(); b.Size.Width > 360 || b.Size.Height > 470 {
		t.Fatalf("panel = %vx%v, want a bounded card", b.Size.Width, b.Size.Height)
	}
	if len(app.Query("id:acp-option-model-opus")) != 0 {
		t.Fatal("the model list is still in the agent panel")
	}
}

// viewHasText reports whether a view or one of its descendants reads text.
func viewHasText(v *nsgotest.View, text string) bool {
	if v == nil {
		return false
	}
	if v.Text == text {
		return true
	}
	for _, child := range v.Children {
		if viewHasText(child, text) {
			return true
		}
	}
	return false
}

// TestResendTurn sends a finished turn's prompt again as a new turn.
func TestResendTurn(t *testing.T) {
	if testing.Short() || nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	app := fakeACPApp(t)
	newFakeACPSession(t, app)
	app.WaitFor("text:hello", 20*time.Second)
	app.Press("label:重新生成")
	app.WaitUntil(30*time.Second, func() bool { return len(app.Query("text:hello")) >= 2 })
}

func TestACPReplyFooterKeepsActionsAndElapsedWithoutModel(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	screen.WaitFor("id:turn-model", 5*time.Second)
	onNativeUI(t, screen, built, func() {
		sess.backend = "acp"
		sess.acpTurnID = "acp-reply"
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.status.Set(statusRunning)
		sess.runningSig.Set(true)
		// Older ACP records stored the pi default alongside the reply.
		sess.turns.Set([]turn{{ID: "acp-reply", Prompt: "继续", Model: "fixture/pi-default", Status: chat.Running,
			Start: built.cx.Now().Add(-3 * time.Second)}})
	})
	waitTurnActivity(t, screen, "等待回复…")
	onNativeUI(t, screen, built, func() {
		built.applyACPUpdate(sess, acpUpdate{Kind: "agent_thought_chunk", Text: "考虑中"})
	})
	waitTurnActivity(t, screen, "正在思考")
	onNativeUI(t, screen, built, func() {
		built.applyACPUpdate(sess, acpUpdate{Kind: "agent_message_chunk", Text: "ACP 回复"})
	})
	waitTurnActivity(t, screen, "正在接收回复…")
	onNativeUI(t, screen, built, func() { built.acpFinish(sess, "acp-reply", "end_turn", nil) })
	screen.WaitFor("text:ACP 回复", 5*time.Second)
	screen.WaitFor("id:turn-copy", 5*time.Second)
	screen.WaitFor("id:turn-share", 5*time.Second)
	screen.WaitFor("id:turn-favorite", 5*time.Second)
	screen.WaitFor("id:turn-elapsed", 5*time.Second)
	if screen.Exists("id:turn-model") || screen.Exists("text:fixture/pi-default") {
		t.Fatal("the ACP footer showed the pi default as the reply model")
	}
}

// TestACPChangeSummary offers an explicit edit action on a changed file.
func TestACPChangeSummary(t *testing.T) {
	if testing.Short() || nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	app := fakeACPApp(t)
	newFakeACPSession(t, app)
	waitApp(app, "id:turn-change-0", 60*time.Second)
	app.Press("id:turn-change-edit-0")
	app.WaitFor("id:editor-close", 10*time.Second)
	waitApp(app, "text:EDITED-CONTENT", 10*time.Second)
}
