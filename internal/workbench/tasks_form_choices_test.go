//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

// taskChoicesFixture opens the task editor on a data directory with one
// custom ACP preset and one custom agent.
func taskChoicesFixture(t *testing.T) (*nsgotest.App, *app, string) {
	t.Helper()
	dir := t.TempDir()
	st := &store{dir: dir}
	writeACPChoice(t, &app{st: st}, "Custom one")
	if err := saveCustomAgentsIn(filepath.Join(dir, "agents"),
		[]agentPersona{{ID: "helper", Name: "Helper one", Prompt: "Check first"}}); err != nil {
		t.Fatal(err)
	}
	screen, a := taskFormFixture(t, 960, 640, 1, false)
	screen.Post(func() {
		a.st = st
		a.toaster = ui.NewToaster(a.cx)
		a.acpManager = core.NewSignalFunc(a.cx, acpManagerSnapshot{}, nil)
		a.agentManageRev = core.NewSignal(a.cx, 0)
		a.taskPreset.Set("")
		a.taskFormOpen.Set(false)
	})
	screen.Settle()
	screen.Post(func() { a.taskFormOpen.Set(true) })
	screen.WaitFor("id:task-preset-custom", 5*time.Second)
	screen.WaitFor("id:task-persona-helper", 5*time.Second)
	return screen, a, dir
}

func TestTaskFormChoicesSaveUsesPublishedPresets(t *testing.T) {
	screen, a, dir := taskChoicesFixture(t)
	screen.WaitFor(`id:task-preset-custom >> text:"Custom one"`, 5*time.Second)
	// Removing the file after publication proves saving does not reread it.
	if err := os.Remove(filepath.Join(dir, "acp", "presets.json")); err != nil {
		t.Fatal(err)
	}
	screen.Post(func() {
		a.taskName.Set("nightly")
		a.taskPrompt.Set("summarise")
		a.taskPreset.Set("custom")
	})
	screen.Press("id:task-save")
	screen.WaitUntil(5*time.Second, func() bool { return len(a.taskList()) == 1 })
	if got := a.taskList()[0]; got.Backend != "acp" || got.ACPPreset != "custom" {
		t.Fatalf("saved task = %+v, want the published custom preset", got)
	}
	if got := a.taskErr.GetUntracked(); got != "" {
		t.Fatalf("task error = %q, want none", got)
	}
}

func TestTaskFormChoicesRejectUnreadPresets(t *testing.T) {
	screen, a, _ := taskChoicesFixture(t)
	screen.Post(func() {
		a.taskName.Set("nightly")
		a.taskPrompt.Set("summarise")
		a.taskPreset.Set("custom")
		a.saveTaskForm(nil)
	})
	screen.Settle()
	if got, want := a.taskErr.GetUntracked(), "ACP 后端要选一个预设。"; got != want || len(a.taskList()) != 0 {
		t.Fatalf("saving without a read preset list: error=%q tasks=%+v, want %q and no task", got, a.taskList(), want)
	}
	screen.Post(func() {
		a.taskPreset.Set("")
		a.saveTaskForm([]acpPreset{{ID: "first", Name: "First"}, {ID: "custom", Name: "Custom"}})
	})
	screen.WaitUntil(5*time.Second, func() bool { return len(a.taskList()) == 1 })
	if list := a.taskList(); len(list) != 1 || list[0].ACPPreset != "first" {
		t.Fatalf("empty preset saved as %+v, want the first published preset", list)
	}
}

func TestTaskFormChoicesReopenRereadsAndKeepsDraft(t *testing.T) {
	screen, a, dir := taskChoicesFixture(t)
	screen.Type("id:task-field-name", "keep ")
	before := screen.Find("id:task-field-name").ID
	writeACPChoice(t, &app{st: &store{dir: dir}}, "Custom two")
	if err := saveCustomAgentsIn(filepath.Join(dir, "agents"),
		[]agentPersona{{ID: "helper", Name: "Helper two", Prompt: "Check first"}}); err != nil {
		t.Fatal(err)
	}
	screen.Post(func() {
		a.acpManager.Set(acpManagerSnapshot{checked: true})
		a.agentManageRev.Set(1)
	})
	screen.WaitUntil(5*time.Second, func() bool {
		return len(screen.Query(`id:task-preset-custom >> text:"Custom two"`)) == 1 &&
			len(screen.Query(`id:task-persona-helper >> text:"Helper two"`)) == 1
	})
	screen.Type("id:task-field-name", "typing")
	field := screen.Find("id:task-field-name")
	if field.ID != before || field.Text != "keep typing" || !field.Focused {
		t.Fatalf("choice refresh disturbed the form: id=%v want=%v text=%q focused=%t", field.ID, before, field.Text, field.Focused)
	}
	if nsgotest.Target() != "" {
		screen.Screenshot("ui-audit/task-form-choices")
	}

	// Closing and reopening reads the files again.
	if err := os.Remove(filepath.Join(dir, "acp", "presets.json")); err != nil {
		t.Fatal(err)
	}
	screen.Post(func() { a.taskFormOpen.Set(false) })
	screen.Settle()
	screen.Post(func() { a.taskFormOpen.Set(true) })
	screen.WaitFor("id:task-preset-claude", 5*time.Second)
	if got := len(screen.Query("id:task-preset-custom")); got != 0 {
		t.Fatalf("reopened form shows %d removed custom presets", got)
	}
}
