//go:build !js && !android && !ios

package workbench

import (
	"os"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func agentChoicesUIFixture(t *testing.T, control string) (*nsgotest.App, *app) {
	t.Helper()
	files := &app{st: &store{dir: t.TempDir()}}
	writeAgentChoice(t, files, "Custom one")
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, st: files.st, toaster: ui.NewToaster(cx),
			agentManageRev: core.NewSignal(cx, 0), langRev: core.NewSignal(cx, 0),
			agentManageErr: core.NewSignal(cx, ""), agentWriting: core.NewSignal(cx, false), agentEditID: core.NewSignal(cx, ""),
			agentEditKey: core.NewSignal(cx, ""), agentEditName: core.NewSignal(cx, ""),
			agentEditDesc: core.NewSignal(cx, ""), agentEditPrompt: core.NewSignal(cx, ""),
			agentOpen: core.NewSignal(cx, control == "dialog"), agentApply: core.NewSignal(cx, false),
			agentBackend: core.NewSignal(cx, "pi"), activeWS: core.NewSignal(cx, ""),
			activeID: core.NewSignal(cx, ""), workspaces: core.NewSignalFunc[[]*workspace](cx, nil, nil)}
		var node core.Node
		switch control {
		case "manager":
			node = a.agentsPane()
		case "chip":
			s := &session{personaID: "custom", uiSeq: core.NewSignal(cx, 0)}
			node = core.View{Style: core.Style{Direction: core.Row}, Children: []core.Node{a.personaChip(s)}}
		case "dialog":
			node = a.agentDialog()
		}
		draft := core.NewSignal(cx, "")
		return core.View{Style: ui.FillRest.Merge(core.Style{Padding: core.All(16), Gap: 12}), Children: []core.Node{
			node,
			core.Input{Value: draft.Get, OnChange: draft.Set, TestID: "agent-test-draft", Label: "Draft",
				Style: core.Style{Height: core.Pt(36), FlexShrink: 0, Background: ui.ColorsOf(cx).Field()}},
		}}
	}, nsgotest.Size(960, 740), nsgotest.Idiom(core.IdiomDesktop))
	return screen, a
}

func TestAgentChoicesManagerRefreshKeepsForm(t *testing.T) {
	screen, a := agentChoicesUIFixture(t, "manager")
	screen.Press("id:agent-filter-custom")
	screen.WaitFor("id:agent-edit-custom", 5*time.Second)
	// Editing uses the displayed snapshot, even if its source has gone away.
	if err := os.Remove(a.customAgentsFile()); err != nil {
		t.Fatal(err)
	}
	screen.Press("id:agent-edit-custom")
	if got := screen.Find("id:agent-field-name").Text; got != "Custom one" {
		t.Fatalf("edited name = %q, want the displayed snapshot", got)
	}
	screen.Type("id:agent-field-prompt", " draft")
	before := screen.Find("id:agent-field-prompt")
	beforeID, beforeText := before.ID, before.Text
	writeAgentChoice(t, a, "Custom two")
	screen.Post(func() { a.bumpAgentRev() })
	screen.WaitFor(`id:agent-select-custom >> text:"Custom two"`, 5*time.Second)
	field := screen.Find("id:agent-field-prompt")
	if field.ID != beforeID || field.Text != beforeText || !field.Focused {
		t.Fatalf("refresh disturbed form: id=%v want=%v text=%q want=%q focused=%t", field.ID, beforeID, field.Text, beforeText, field.Focused)
	}
	if name := screen.Find("id:agent-field-name").Text; name != "Custom one" {
		t.Fatalf("refresh replaced edited name: %q", name)
	}
	screen.Type("id:agent-field-prompt", " typing")
	if got := screen.Find("id:agent-field-prompt").Text; got != beforeText+" typing" {
		t.Fatalf("continued input = %q, want %q", got, beforeText+" typing")
	}
	screen.Screenshot("ui-audit/agent-manager-refresh")
}

func TestAgentChoicesManagerSaveRefreshesList(t *testing.T) {
	screen, a := agentChoicesUIFixture(t, "manager")
	screen.Press("id:agent-filter-custom")
	screen.WaitFor("id:agent-edit-custom", 5*time.Second)
	screen.Press("id:agent-new")
	screen.WaitFor("id:agent-form", 5*time.Second)
	canceledID := a.agentEditKey.GetUntracked()
	screen.Type("id:agent-field-name", "Discarded draft")
	screen.Press("id:agent-cancel")
	screen.WaitForGone("id:agent-form", 5*time.Second)
	if list := a.customAgents(); len(list) != 1 || list[0].ID != "custom" {
		t.Fatalf("cancel wrote a draft: %+v", list)
	}
	screen.Press("id:agent-new")
	screen.WaitFor("id:agent-form", 5*time.Second)
	id := a.agentEditKey.GetUntracked()
	if id == "" || id == canceledID || screen.Exists("id:agent-field-id") || screen.Find("id:agent-field-name").Text != "" {
		t.Fatalf("new draft did not get a fresh hidden ID: %q after %q", id, canceledID)
	}
	screen.Type("id:agent-field-name", "Helper")
	screen.Type("id:agent-field-prompt", "Check first")
	screen.Press("id:agent-save")
	screen.WaitForGone("id:agent-form", 5*time.Second)
	screen.WaitFor("id:agent-edit-"+id, 5*time.Second)
	screen.Press("id:agent-edit-" + id)
	screen.WaitFor("id:agent-form", 5*time.Second)
	screen.Clear("id:agent-field-name")
	screen.Type("id:agent-field-name", "Renamed helper")
	screen.Press("id:agent-save")
	screen.WaitForGone("id:agent-form", 5*time.Second)
	for _, p := range a.customAgents() {
		if p.ID == id && p.Name == "Renamed helper" && p.Prompt == "Check first" {
			return
		}
	}
	t.Fatalf("renamed agent did not keep its ID and prompt: %+v", a.customAgents())
}

func TestAgentChoicesIncludesPiDeckAssistants(t *testing.T) {
	screen, _ := agentChoicesUIFixture(t, "manager")
	for _, tt := range []struct{ id, name, prompt string }{
		{"pideck-help", "PiDeck 小助手", "Go/NSGo 版 PiDeck 的使用向导"},
		{"pideck-diagnosis", "PiDeck 问题诊断助手", "设置 → 诊断"},
	} {
		screen.Clear("id:agent-search")
		screen.Type("id:agent-search", tt.id)
		screen.WaitFor("id:agent-select-"+tt.id, 5*time.Second)
		screen.Press("id:agent-select-" + tt.id)
		screen.Find("label:" + tt.name)
		screen.Find("text:" + tt.prompt)
	}
}

func TestAgentChoicesChipRefreshKeepsDraft(t *testing.T) {
	screen, a := agentChoicesUIFixture(t, "chip")
	screen.WaitFor(`text:"Custom one"`, 5*time.Second)
	screen.Type("id:agent-test-draft", "keep ")
	before := screen.Find("id:agent-test-draft")
	writeAgentChoice(t, a, "Custom two")
	screen.Post(func() { a.bumpAgentRev() })
	screen.WaitFor(`text:"Custom two"`, 5*time.Second)
	field := screen.Find("id:agent-test-draft")
	if field.ID != before.ID || field.Text != "keep " || !field.Focused {
		t.Fatalf("chip refresh disturbed draft: id=%v want=%v text=%q focused=%t", field.ID, before.ID, field.Text, field.Focused)
	}
	screen.Type("id:agent-test-draft", "typing")
	if got := screen.Find("id:agent-test-draft").Text; got != "keep typing" {
		t.Fatalf("continued draft = %q", got)
	}
	screen.Screenshot("ui-audit/agent-chip-refresh")
}

func TestAgentChoicesDialogReopensWithCurrentFiles(t *testing.T) {
	screen, a := agentChoicesUIFixture(t, "dialog")
	screen.WaitFor("id:agent-custom", 5*time.Second)
	for _, size := range []core.Size{{Width: 960, Height: 740}, {Width: 600, Height: 420}} {
		screen.Resize(size.Width, size.Height)
		screen.Settle()
		dialogInside(t, screen, "id:agent-dialog", size.Width, size.Height)
		dialogInside(t, screen, "label:关闭", size.Width, size.Height)
		screen.ScrollIntoView("id:agent-custom")
		screen.WaitFor("id:agent-custom", 5*time.Second)
		viewport := screen.Find("id:agent-choices-scroll").Bounds()
		row := screen.Find("id:agent-custom").Bounds()
		if row.Origin.X+row.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
			t.Fatalf("agent row entered scrollbar gutter: row=%+v viewport=%+v", row, viewport)
		}
	}
	screen.Screenshot("ui-audit/agent-choices-dialog-custom")
	screen.Key("escape")
	screen.WaitForGone("id:agent-dialog", 5*time.Second)
	if err := os.Remove(a.customAgentsFile()); err != nil {
		t.Fatal(err)
	}
	screen.Post(func() { a.agentOpen.Set(true) })
	screen.WaitFor("id:agent-review", 5*time.Second)
	screen.WaitForGone("id:agent-custom", 5*time.Second)
	screen.Screenshot("ui-audit/agent-choices-dialog")
}
