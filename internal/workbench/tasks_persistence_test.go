//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/nsgo-dev/nsgo/ui"
)

func TestTaskFormSaveFailurePreservesDraftAndSavedTasks(t *testing.T) {
	for _, editing := range []bool{false, true} {
		name := "create"
		if editing {
			name = "edit"
		}
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			st, err := newStore(dir)
			if err != nil {
				t.Fatal(err)
			}
			screen, a := taskFormFixture(t, 960, 640, 1, false)
			screen.Post(func() {
				a.st = st
				a.toaster = ui.NewToaster(a.cx)
				a.taskBackend.Set("pi")
				a.taskName.Set("original")
				a.taskPrompt.Set("original prompt")
				a.saveTaskForm(nil)
			})
			screen.Settle()
			original := a.taskList()
			path := filepath.Join(dir, "tasks.json")
			raw, err := os.ReadFile(path)
			if err != nil || len(original) != 1 {
				t.Fatalf("initial save: tasks=%+v error=%v", original, err)
			}
			blocked := filepath.Join(t.TempDir(), "not-a-directory")
			if err := os.WriteFile(blocked, []byte("blocked"), 0o600); err != nil {
				t.Fatal(err)
			}
			screen.Post(func() {
				if !editing {
					a.taskEditID.Set("")
				}
				a.taskName.Set("new draft")
				a.taskPrompt.Set("new prompt")
				st.dir = blocked
				a.saveTaskForm(nil)
			})
			screen.Settle()
			if a.taskErr.GetUntracked() == "" {
				t.Fatal("failed persistence was reported as a successful save")
			}
			if got := a.taskList(); !reflect.DeepEqual(got, original) {
				t.Fatalf("failed save changed active tasks: got=%+v want=%+v", got, original)
			}
			if !a.taskFormOpen.GetUntracked() || a.taskName.GetUntracked() != "new draft" || a.taskPrompt.GetUntracked() != "new prompt" {
				t.Fatal("failed save lost the open form or its draft")
			}
			wantID := ""
			if editing {
				wantID = original[0].ID
			}
			if a.taskEditID.GetUntracked() != wantID {
				t.Fatal("failed save changed the editor's task identity")
			}
			if saved, err := os.ReadFile(path); err != nil || string(saved) != string(raw) {
				t.Fatalf("failed save changed the saved file: %s (%v)", saved, err)
			}
			screen.Post(func() {
				st.dir = dir
				a.saveTaskForm(nil)
			})
			screen.Settle()
			var saved tasksFile
			raw, err = os.ReadFile(path)
			if err != nil || json.Unmarshal(raw, &saved) != nil {
				t.Fatalf("retry did not write a task file: %s (%v)", raw, err)
			}
			wantCount := 2
			if editing {
				wantCount = 1
			}
			if a.taskErr.GetUntracked() != "" || len(saved.Tasks) != wantCount || len(a.taskList()) != wantCount {
				t.Fatalf("retry failed or duplicated a task: %+v, error=%q", saved.Tasks, a.taskErr.GetUntracked())
			}
			var found bool
			for _, task := range saved.Tasks {
				if task.Name == "new draft" && task.Prompt == "new prompt" && task.ID == a.taskEditID.GetUntracked() {
					found = true
				}
			}
			if !found {
				t.Fatal("retry did not persist the retained draft")
			}
		})
	}
}

func TestTaskFileWriteErrors(t *testing.T) {
	for _, mode := range []string{"missing-store", "parent-is-file", "destination-is-directory"} {
		t.Run(mode, func(t *testing.T) {
			a := &app{}
			if mode != "missing-store" {
				dir := t.TempDir()
				a.st = &store{dir: dir}
				if mode == "parent-is-file" {
					path := filepath.Join(dir, "blocked")
					if err := os.WriteFile(path, []byte("blocked"), 0o600); err != nil {
						t.Fatal(err)
					}
					a.st.dir = path
				} else if err := os.Mkdir(a.tasksPath(), 0o700); err != nil {
					t.Fatal(err)
				}
			}
			a.taskMu.Lock()
			err := a.saveTasksLocked()
			a.taskMu.Unlock()
			if err == nil {
				t.Fatal("task persistence discarded a filesystem error")
			}
		})
	}
}

func TestTaskMutationSaveFailurePreservesSavedTask(t *testing.T) {
	for _, remove := range []bool{false, true} {
		name := "toggle"
		if remove {
			name = "remove"
		}
		t.Run(name, func(t *testing.T) {
			screen, a := taskFormFixture(t, 960, 640, 1, false)
			blocked := filepath.Join(t.TempDir(), "not-a-directory")
			if err := os.WriteFile(blocked, []byte("blocked"), 0o600); err != nil {
				t.Fatal(err)
			}
			screen.Post(func() {
				a.st = &store{dir: blocked}
				a.toaster = ui.NewToaster(a.cx)
				a.tasks = []*scheduledTask{{ID: "original", Name: "saved", Enabled: true}}
			})
			screen.Settle()
			before := a.taskList()
			screen.Post(func() {
				if remove {
					a.removeTask("original")
				} else {
					a.toggleTask("original", false)
				}
			})
			screen.Settle()
			if got := a.taskList(); !reflect.DeepEqual(got, before) {
				t.Fatalf("failed %s changed active tasks: %+v", name, got)
			}
			if a.taskErr.GetUntracked() == "" {
				t.Fatal("failed task mutation has no visible error")
			}
		})
	}
}
