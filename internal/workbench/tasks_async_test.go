//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func taskWriteFixture(t *testing.T) (*nsgotest.App, *app) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", dir)
	screen, a := taskFormFixture(t, 960, 640, 1, false)
	screen.Post(func() {
		a.st = &store{dir: dir}
		a.toaster = ui.NewToaster(a.cx)
		a.taskBackend.Set("pi")
		base := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
		a.tasks = []*scheduledTask{
			{ID: "first", Name: "First", Prompt: "first prompt", Enabled: true, Cron: "* * * * *", CreatedAt: base, LastScheduledAt: base},
			{ID: "second", Name: "Second", Prompt: "second prompt", CreatedAt: base, LastScheduledAt: base},
		}
		a.taskRuns = []taskRun{
			{ID: "r1", TaskID: "first", TaskName: "First", Status: taskRunning, StartedAt: base},
			{ID: "r2", TaskID: "second", TaskName: "Second", Status: taskOK, StartedAt: base.Add(-time.Hour)},
		}
	})
	screen.Settle()
	if err := writeTasks(a.tasksPath(), tasksFile{Tasks: a.taskList(), Runs: a.taskRunList()}); err != nil {
		t.Fatal(err)
	}
	return screen, a
}

// Hold the preceding snapshot as if its disk operation were still in flight.
// Later edits use the real serializer and atomic file writer after release.
func holdTaskWriteQueue(t *testing.T, screen *nsgotest.App, a *app) (chan tasksFile, func()) {
	t.Helper()
	previous := make(chan tasksFile, 1)
	file := tasksFile{Version: 1, Tasks: a.taskList(), Runs: a.taskRunList()}
	screen.Post(func() {
		a.taskMu.Lock()
		a.taskWriteTail = previous
		a.taskMu.Unlock()
	})
	screen.Settle()
	release := sync.OnceFunc(func() { previous <- file })
	t.Cleanup(release)
	return previous, release
}

func taskQueueTail(a *app) chan tasksFile {
	a.taskMu.Lock()
	defer a.taskMu.Unlock()
	return a.taskWriteTail
}

func readTaskFile(t *testing.T, a *app) tasksFile {
	t.Helper()
	raw, err := os.ReadFile(a.tasksPath())
	if err != nil {
		t.Fatal(err)
	}
	var file tasksFile
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	return file
}

func TestTaskQueuedSaveKeepsNewDraftAndIdentity(t *testing.T) {
	screen, a := taskWriteFixture(t)
	_, release := holdTaskWriteQueue(t, screen, a)
	screen.Post(func() {
		a.taskName.Set("saved snapshot")
		a.taskPrompt.Set("saved prompt")
	})
	screen.Settle()
	before := screen.Find("id:task-field-name").ID
	screen.Press("id:task-save")
	if !screen.Find("id:task-save").Props.Busy || !a.taskSaving {
		t.Fatal("pending save did not expose its busy state")
	}
	screen.Press("id:task-save") // Busy buttons keep focus but ignore presses.
	screen.Clear("id:task-field-name")
	screen.Type("id:task-field-name", "newer draft")
	screen.Post(func() { a.saveTaskForm(nil) }) // The handler also refuses duplicates.
	screen.Settle()
	if len(a.taskList()) != 2 || a.taskEditID.GetUntracked() != "" {
		t.Fatal("unpersisted create entered the scheduler or editor identity")
	}
	field := screen.Find("id:task-field-name")
	if field.ID != before || field.Text != "newer draft" || !field.Focused {
		t.Fatalf("waiting for disk disturbed input: id=%v want=%v text=%q focused=%t", field.ID, before, field.Text, field.Focused)
	}
	if nsgotest.Target() != "" {
		screen.Screenshot("ui-audit/task-save-pending-draft")
	}
	release()
	screen.WaitUntil(5*time.Second, func() bool { return !a.taskSaving })
	id := a.taskEditID.GetUntracked()
	if id == "" || len(a.taskList()) != 3 || a.taskByID(id).Name != "saved snapshot" || a.taskName.GetUntracked() != "newer draft" {
		t.Fatalf("save lost its snapshot, identity or newer draft: id=%q tasks=%+v draft=%q", id, a.taskList(), a.taskName.GetUntracked())
	}
	if field = screen.Find("id:task-field-name"); field.ID != before || !field.Focused {
		t.Fatalf("save completion replaced or unfocused the input: id=%v want=%v focused=%t", field.ID, before, field.Focused)
	}
	screen.Press("id:task-save")
	screen.WaitUntil(5*time.Second, func() bool { return !a.taskSaving })
	if file := readTaskFile(t, a); len(file.Tasks) != 3 || a.taskByID(id).Name != "newer draft" {
		t.Fatalf("saving the new draft duplicated the task or lost the edit: %+v", file.Tasks)
	}
}

func TestTaskQueuedResultBelongsToOriginalForm(t *testing.T) {
	for _, fail := range []bool{false, true} {
		name := "success"
		if fail {
			name = "failure"
		}
		t.Run(name, func(t *testing.T) {
			screen, a := taskWriteFixture(t)
			_, release := holdTaskWriteQueue(t, screen, a)
			if fail {
				if err := os.Remove(a.tasksPath()); err != nil {
					t.Fatal(err)
				}
				if err := os.Mkdir(a.tasksPath(), 0o700); err != nil {
					t.Fatal(err)
				}
			}
			screen.Post(func() {
				a.editTask("first")
				a.taskProject.Set("/projects/project-0")
				a.taskName.Set("old request")
				a.saveTaskForm(nil)
				a.taskFormOpen.Set(false)
				a.editTask("first") // The same task, but a new editor lifetime.
				a.taskName.Set("reopened draft")
			})
			screen.Settle()
			release()
			screen.WaitUntil(5*time.Second, func() bool { return !a.taskSaving })
			if a.taskName.GetUntracked() != "reopened draft" || a.taskEditID.GetUntracked() != "first" || a.taskErr.GetUntracked() != "" {
				t.Fatalf("late %s changed the reopened editor: draft=%q id=%q error=%q", name, a.taskName.GetUntracked(), a.taskEditID.GetUntracked(), a.taskErr.GetUntracked())
			}
			want := "old request"
			if fail {
				want = "First"
			}
			if got := a.taskByID("first").Name; got != want {
				t.Fatalf("persisted task name=%q, want %q", got, want)
			}
		})
	}
}

func TestTaskQueuedMutationsKeepHistoryAndOrder(t *testing.T) {
	screen, a := taskWriteFixture(t)
	_, release := holdTaskWriteQueue(t, screen, a)
	before := a.taskList()
	screen.Post(func() {
		a.toggleTask("first", false)
		a.removeTask("second")
	})
	screen.Settle()
	a.finishTaskRun(*before[0], "r1", "result-session", taskOK, "")
	screen.Settle()
	screen.Post(func() {
		a.toggleTask("first", true)
		a.removeTask("second")
	})
	screen.Settle()
	if !reflect.DeepEqual(a.taskList(), before) || a.taskRunList()[0].Status != taskRunning {
		t.Fatal("queued edits published before persistence")
	}
	release()
	screen.WaitUntil(5*time.Second, func() bool { return taskQueueTail(a) == nil })
	file := readTaskFile(t, a)
	if len(file.Tasks) != 1 || file.Tasks[0].ID != "first" || !file.Tasks[0].Enabled || file.Tasks[0].LastStatus != taskOK {
		t.Fatalf("queued edits were lost or reordered: %+v", file.Tasks)
	}
	if len(file.Runs) != 2 || file.Runs[0].Status != taskOK || file.Runs[0].SessionID != "result-session" || file.Runs[1].TaskID != "second" {
		t.Fatalf("task edits lost completion or deleted-task history: %+v", file.Runs)
	}
	if got := a.taskRunList(); got[0].Status != taskOK || got[0].SessionID != "result-session" {
		t.Fatalf("published history differs from disk: %+v", got)
	}
}

func TestTaskFailedQueuedEditsDoNotLeakIntoNextSave(t *testing.T) {
	screen, a := taskWriteFixture(t)
	before := a.taskList()
	dir := a.st.dir
	blocked := filepath.Join(t.TempDir(), "not-a-directory")
	if err := os.WriteFile(blocked, []byte("blocked"), 0o600); err != nil {
		t.Fatal(err)
	}
	screen.Post(func() {
		a.st.dir = blocked
		a.toggleTask("first", false)
		a.removeTask("second")
		a.taskName.Set("failed create")
		a.taskPrompt.Set("failed prompt")
		a.saveTaskForm(nil)
	})
	screen.WaitUntil(5*time.Second, func() bool { return taskQueueTail(a) == nil })
	if !reflect.DeepEqual(a.taskList(), before) || a.taskErr.GetUntracked() == "" {
		t.Fatal("failed queued edits changed the active tasks or lost their error")
	}
	screen.Post(func() {
		a.st.dir = dir
		a.toggleTask("first", false)
	})
	screen.WaitUntil(5*time.Second, func() bool { return taskQueueTail(a) == nil })
	file := readTaskFile(t, a)
	if len(file.Tasks) != 2 || file.Tasks[0].Enabled || file.Tasks[1].ID != "second" {
		t.Fatalf("later save included a failed create or removal: %+v", file.Tasks)
	}
}

func TestTaskCompletionWriteFailureKeepsRuntimeFacts(t *testing.T) {
	screen, a := taskWriteFixture(t)
	if err := os.Remove(a.tasksPath()); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(a.tasksPath(), 0o700); err != nil {
		t.Fatal(err)
	}
	a.finishTaskRun(*a.taskByID("first"), "r1", "result-session", taskOK, "")
	screen.WaitUntil(5*time.Second, func() bool { return a.taskRunList()[0].Status == taskOK && taskQueueTail(a) == nil })
	if err := os.Remove(a.tasksPath()); err != nil {
		t.Fatal(err)
	}
	screen.Post(func() { a.toggleTask("first", false) })
	screen.WaitUntil(5*time.Second, func() bool { return taskQueueTail(a) == nil })
	file := readTaskFile(t, a)
	if file.Tasks[0].LastStatus != taskOK || file.Runs[0].Status != taskOK || file.Runs[0].SessionID != "result-session" {
		t.Fatalf("a later save lost an actual completion whose first write failed: %+v", file)
	}
}

func TestTaskPendingTicksClaimOccurrenceOnce(t *testing.T) {
	screen, a := taskWriteFixture(t)
	_, release := holdTaskWriteQueue(t, screen, a)
	now := a.taskByID("first").LastScheduledAt.Add(2 * time.Minute)
	screen.Post(func() {
		a.taskRunning = map[string]bool{"first": true} // Record a skip without launching an agent.
		a.taskTick(now)
		a.taskTick(now)
	})
	screen.Settle()
	release()
	screen.WaitUntil(5*time.Second, func() bool { return taskQueueTail(a) == nil })
	file := readTaskFile(t, a)
	if !file.Tasks[0].LastScheduledAt.Equal(now) || len(file.Runs) != 3 || file.Runs[0].Status != taskSkipped {
		t.Fatalf("pending ticks duplicated an occurrence or lost its cursor: %+v", file)
	}
}

func TestTaskQueuedDeletionPreventsPendingRun(t *testing.T) {
	screen, a := taskWriteFixture(t)
	_, release := holdTaskWriteQueue(t, screen, a)
	screen.Post(func() {
		a.removeTask("first")
		a.runTaskNow("first") // It still exists in the published list at this point.
	})
	screen.Settle()
	release()
	screen.WaitUntil(5*time.Second, func() bool { return taskQueueTail(a) == nil })
	a.taskMu.Lock()
	running := a.taskRunning["first"]
	a.taskMu.Unlock()
	if file := readTaskFile(t, a); len(file.Tasks) != 1 || len(file.Runs) != 2 || running {
		t.Fatalf("a pending run resurrected the removed task: %+v running=%t", file, running)
	}
}

func TestTaskShutdownFlushesWithoutPublication(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("the headless graph can intentionally stop processing publication")
	}
	screen, a := taskWriteFixture(t)
	_, release := holdTaskWriteQueue(t, screen, a)
	screen.Post(func() {
		a.toggleTask("first", false)
		a.removeTask("second")
	})
	screen.Settle()
	finished := make(chan struct{})
	go func() {
		Shutdown()
		close(finished)
	}()
	release()
	select {
	case <-finished:
	case <-time.After(5 * time.Second):
		t.Fatal("shutdown waited for graph publication instead of flushing task writes")
	}
	if file := readTaskFile(t, a); len(file.Tasks) != 1 || file.Tasks[0].Enabled {
		t.Fatalf("shutdown lost or reordered pending task writes: %+v", file)
	}
	if len(a.taskList()) != 2 {
		t.Fatal("the fixture processed graph publication while shutdown was waiting")
	}
	screen.Settle()
}

func TestRemoteTaskActionWaitsForPublication(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("request scheduling is driven on the headless graph")
	}
	screen, a := taskWriteFixture(t)
	previous, release := holdTaskWriteQueue(t, screen, a)
	finished := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/api/tasks/first/toggle", strings.NewReader(`{"enabled":false}`))
		(&remoteHost{app: a}).handleTaskAction(rec, req)
		finished <- rec
	}()
	screen.WaitUntil(5*time.Second, func() bool { return taskQueueTail(a) != previous })
	select {
	case rec := <-finished:
		t.Fatalf("remote action replied before its queued task change: %d %s", rec.Code, rec.Body.String())
	default:
	}
	release()
	var response *httptest.ResponseRecorder
	screen.WaitUntil(5*time.Second, func() bool {
		select {
		case response = <-finished:
			return true
		default:
			return false
		}
	})
	if response.Code != http.StatusOK || a.taskByID("first").Enabled || readTaskFile(t, a).Tasks[0].Enabled {
		t.Fatalf("remote success preceded publication or persistence: %d %s", response.Code, response.Body.String())
	}
}
