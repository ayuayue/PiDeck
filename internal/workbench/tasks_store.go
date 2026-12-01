//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"github.com/nsgo-dev/nsgo/ui"
)

var taskWrites sync.WaitGroup

func cloneTasksFile(file tasksFile) tasksFile {
	tasks := make([]*scheduledTask, 0, len(file.Tasks))
	for _, task := range file.Tasks {
		next := *task
		tasks = append(tasks, &next)
	}
	file.Tasks = tasks
	file.Runs = append([]taskRun(nil), file.Runs...)
	return file
}

// writeTasks owns its snapshot, never holding taskMu across disk work.
func writeTasks(path string, file tasksFile) error {
	if path == "" {
		return fmt.Errorf("tasks.json: %w", os.ErrNotExist)
	}
	file.Version = 1
	file.Runs = trimTaskRuns(file.Runs)
	data, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(path, data, 0o644)
}

// editTasks chains edits to the preceding snapshot without disk work under
// taskMu. Completions can register from their worker, even after the graph stops.
// User edits enter the snapshot only after persistence succeeds; actual runtime
// events and cursors survive failure. Only publication and after run on the graph.
func (a *app) editTasks(edit func(*tasksFile) (bool, error), keepOnFailure bool, after func(error)) <-chan struct{} {
	path := a.tasksPath()
	done := make(chan tasksFile, 1)
	published := make(chan struct{})
	a.taskMu.Lock()
	previous := a.taskWriteTail
	var file tasksFile
	if previous == nil {
		file = cloneTasksFile(tasksFile{Version: 1, Tasks: a.tasks, Runs: a.taskRuns})
	}
	a.taskWriteTail = done
	taskWrites.Add(1)
	a.taskMu.Unlock()
	go func() {
		defer taskWrites.Done()
		if previous != nil {
			file = <-previous
		}
		next := cloneTasksFile(file)
		changed, err := edit(&next)
		if err != nil {
			changed = false
		} else if changed {
			err = writeTasks(path, next)
		}
		publish := changed && (err == nil || keepOnFailure)
		if !publish {
			next = file
		}
		a.cx.Post(func() {
			defer close(published)
			a.taskMu.Lock()
			if a.taskWriteTail == done {
				a.taskWriteTail = nil
			}
			if publish {
				a.tasks, a.taskRuns = next.Tasks, next.Runs
			}
			a.taskMu.Unlock()
			if publish {
				a.bumpTaskRev()
			}
			if after != nil {
				after(err)
			} else if err != nil {
				a.toast(ui.ToastError, "保存失败", err.Error())
			}
		})
		// Post before releasing the next writer, preserving graph order too.
		done <- next
	}()
	return published
}

func (a *app) taskEditResult(seq uint64, err error) {
	if err != nil {
		if seq == a.taskFormSeq {
			a.taskErr.Set(err.Error())
		}
		a.toast(ui.ToastError, "保存失败", err.Error())
	}
}
