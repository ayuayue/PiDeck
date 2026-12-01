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

func acpChoicesUIFixture(t *testing.T, control string) (*nsgotest.App, *app, *session) {
	t.Helper()
	home := t.TempDir()
	files := &app{st: &store{dir: home}}
	writeACPChoice(t, files, "Custom one")
	var a *app
	var s *session
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, st: files.st,
			acpManager: core.NewSignalFunc(cx, acpManagerSnapshot{}, nil),
			acpOpen:    core.NewSignal(cx, control == "dialog"),
			activeWS:   core.NewSignal(cx, ""), activeID: core.NewSignal(cx, ""),
			workspaces: core.NewSignalFunc[[]*workspace](cx, nil, nil)}
		s = &session{ID: "choices", backend: "acp", acpPreset: "custom",
			uiSeq: core.NewSignal(cx, 0), turns: core.NewSignalFunc[[]turn](cx, []turn{{ID: "turn"}}, nil),
			backendOpen: core.NewSignal(cx, false), acpModeOpen: core.NewSignal(cx, false),
			acpModes:   core.NewSignalFunc[[]acpMode](cx, nil, nil),
			acpOptions: core.NewSignalFunc[[]acpConfigOption](cx, nil, nil),
			acpMode:    core.NewSignal(cx, ""), status: core.NewSignal(cx, statusIdle), readySig: core.NewSignal(cx, true)}
		var node core.Node
		switch control {
		case "badge":
			node = a.acpBadge(s)
		case "backend":
			node = a.composerBackendPicker(s)
		case "dialog":
			node = a.acpDialog()
		}
		draft := core.NewSignal(cx, "")
		return core.View{Style: core.Style{FlexGrow: 1, Padding: core.All(24), Gap: 12}, Children: []core.Node{
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter}, Children: []core.Node{node}},
			core.Input{Value: draft.Get, OnChange: draft.Set, TestID: "choices-draft", Label: "Draft",
				Style: core.Style{Height: core.Pt(36), Width: core.Pt(360), Background: ui.ColorsOf(cx).Field()}},
		}}
	}, nsgotest.Size(960, 640), nsgotest.Idiom(core.IdiomDesktop))
	return screen, a, s
}

func TestACPChoicesRefreshKeepsComposerDraft(t *testing.T) {
	for _, control := range []string{"badge", "backend"} {
		t.Run(control, func(t *testing.T) {
			screen, a, s := acpChoicesUIFixture(t, control)
			screen.WaitFor(`text:"Custom one"`, 5*time.Second)
			screen.Type("id:choices-draft", "keep ")
			before := screen.Find("id:choices-draft").ID
			writeACPChoice(t, a, "Custom two")
			screen.Post(func() { a.acpManager.Set(acpManagerSnapshot{checked: true}) })
			screen.WaitFor(`text:"Custom two"`, 5*time.Second)
			screen.Type("id:choices-draft", "typing")
			field := screen.Find("id:choices-draft")
			if field.ID != before || field.Text != "keep typing" || !field.Focused {
				t.Fatalf("%s refresh disturbed composer: id=%v want=%v text=%q focused=%t", control, field.ID, before, field.Text, field.Focused)
			}
			if control == "backend" {
				screen.Press("id:backend-picker")
				screen.WaitFor("id:backend-menu", 5*time.Second)
				screen.ScrollIntoView("role:dialog >> label:Custom two")
				screen.WaitFor("role:dialog >> label:Custom two", 5*time.Second)
				// An existing conversation remains locked after its choices
				// load. Checking the disabled row does not launch a process.
				if screen.Enabled("label:pi") {
					t.Fatal("existing conversation offered a backend switch")
				}
				if s.backend != "acp" || s.acpPreset != "custom" {
					t.Fatalf("locked backend changed: %s/%s", s.backend, s.acpPreset)
				}
			}
			screen.Screenshot("ui-audit/acp-choices-" + control)
		})
	}
}

func TestACPChoicesDialogReopensWithCurrentFiles(t *testing.T) {
	screen, a, _ := acpChoicesUIFixture(t, "dialog")
	screen.WaitFor("id:acp-preset-claude", 5*time.Second)
	for _, size := range []core.Size{{Width: 960, Height: 640}, {Width: 600, Height: 420}} {
		screen.Resize(size.Width, size.Height)
		screen.Settle()
		dialogInside(t, screen, "id:acp-dialog", size.Width, size.Height)
		screen.ScrollIntoView("id:acp-preset-custom")
		screen.WaitFor("id:acp-preset-custom", 5*time.Second)
		screen.WaitFor(`text:"Custom one"`, 5*time.Second)
		viewport := screen.Find("id:acp-choices-scroll").Bounds()
		row := screen.Find("id:acp-preset-custom").Bounds()
		if row.Origin.X+row.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
			t.Fatalf("custom preset entered the scrollbar gutter: row=%+v viewport=%+v", row, viewport)
		}
		dialogInside(t, screen, "label:取消", size.Width, size.Height)
	}
	screen.Screenshot("ui-audit/acp-choices-dialog-custom")
	screen.Key("escape")
	screen.WaitForGone("id:acp-dialog", 5*time.Second)
	if err := os.Remove(a.acpCustomFile()); err != nil {
		t.Fatal(err)
	}
	screen.Post(func() { a.acpOpen.Set(true) })
	screen.WaitFor("id:acp-preset-claude", 5*time.Second)
	screen.WaitForGone("id:acp-preset-custom", 5*time.Second)
	screen.Screenshot("ui-audit/acp-choices-dialog")
}
