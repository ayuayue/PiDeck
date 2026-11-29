//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// saveTasksLocked writes the current snapshot. The caller holds taskMu and
// must restore an unsuccessful user edit before publishing it to the UI.
func (a *app) saveTasksLocked() error {
	path := a.tasksPath()
	if path == "" {
		return fmt.Errorf("tasks.json: %w", os.ErrNotExist)
	}
	runs := trimTaskRuns(append([]taskRun(nil), a.taskRuns...))
	data, err := json.MarshalIndent(tasksFile{Version: 1, Tasks: a.tasks, Runs: runs}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(path, data, 0o644)
}
