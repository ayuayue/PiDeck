//go:build !js && !android && !ios

package workbench

import (
	"os"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestTaskManagementPresetNamesUsePublishedSnapshot(t *testing.T) {
	st := &store{dir: t.TempDir()}
	files := &app{st: st}
	writeACPChoice(t, files, "Original")
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{
			cx: cx, st: st, langRev: core.NewSignal(cx, 0), taskRev: core.NewSignal(cx, 0),
			acpManager: core.NewSignalFunc(cx, acpManagerSnapshot{}, nil),
			tasks: []*scheduledTask{
				{ID: "custom", Name: "daily custom", Cron: "0 9 * * *", Backend: "acp", ACPPreset: "custom"},
				{ID: "builtin", Name: "daily builtin", Cron: "0 9 * * *", Backend: "acp", ACPPreset: "claude"},
				{ID: "missing", Name: "daily missing", Cron: "0 9 * * *", Backend: "acp", ACPPreset: "missing"},
				{ID: "pi", Name: "daily pi", Cron: "0 9 * * *", Backend: "pi"},
			},
		}
		return a.tasksPane()
	}, nsgotest.Size(1000, 1000), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))
	screen.WaitFor(`id:task-row-custom >> text:"ACP · Original"`, 5*time.Second)
	builtin := ""
	for _, p := range acpPresets() {
		if p.ID == "claude" {
			builtin = "ACP · " + p.Name
		}
	}
	if builtin == "" {
		t.Fatal("fixture has no built-in claude preset")
	}
	screen.Find(`id:task-row-builtin >> text:"` + builtin + `"`)
	screen.Find(`id:task-row-missing >> text:"ACP"`)
	screen.Find(`id:task-row-pi >> text:"pi"`)
	screen.Type("id:task-search", "daily")
	before := screen.Find("id:task-search").ID

	// A task redraw must use the published names rather than reread disk.
	writeACPChoice(t, files, "Refreshed")
	screen.Post(a.bumpTaskRev)
	screen.Settle()
	if !screen.Exists(`id:task-row-custom >> text:"ACP · Original"`) {
		t.Fatalf("task redraw reread an unpublished preset name:\n%s", screen.Dump())
	}

	screen.Post(func() { a.acpManager.Set(acpManagerSnapshot{checked: true}) })
	screen.WaitFor(`id:task-row-custom >> text:"ACP · Refreshed"`, 5*time.Second)
	field := screen.Find("id:task-search")
	if field.ID != before || field.Text != "daily" || !field.Focused {
		t.Fatalf("preset refresh disturbed search: id=%v want=%v text=%q focused=%t", field.ID, before, field.Text, field.Focused)
	}

	if err := os.WriteFile(files.acpCustomFile(), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	screen.Post(func() { a.acpManager.Set(acpManagerSnapshot{}) })
	screen.WaitFor(`id:task-row-custom >> text:"ACP"`, 5*time.Second)
	screen.Find(`id:task-row-builtin >> text:"` + builtin + `"`)
	if screen.Exists(`id:task-row-custom >> text:"ACP · Refreshed"`) {
		t.Fatal("unreadable preset kept its stale task label")
	}
	for _, id := range []string{"task-run-custom", "task-edit-custom", "task-delete-custom"} {
		screen.Find("id:" + id)
	}
	shot(screen, "ui-audit/task-list-preset-refresh")
}
