//go:build !js && !android && !ios

package workbench

import (
	"path/filepath"
	"runtime"
	"strings"
)

func fileOperationKey(path string) string {
	path = filepath.Clean(path)
	if runtime.GOOS == "windows" {
		path = strings.ToLower(path)
	}
	return path
}

// Include ancestors so a directory cannot move while a child is changing.
func (a *app) fileOperationPending(paths ...string) bool {
	for _, path := range paths {
		key := fileOperationKey(path)
		for busy := range a.fileOpsBusy {
			if key == busy || strings.HasPrefix(key, busy+string(filepath.Separator)) ||
				strings.HasPrefix(busy, key+string(filepath.Separator)) {
				return true
			}
		}
	}
	return false
}

// work owns only immutable input. Guards and publication stay on the graph.
func (a *app) runFileOperation(paths []string, work func() error, publish func(error)) bool {
	if a.fileOperationPending(paths...) {
		return false
	}
	if a.fileOpsBusy == nil {
		a.fileOpsBusy = make(map[string]bool)
	}
	keys := make([]string, len(paths))
	for i, path := range paths {
		keys[i] = fileOperationKey(path)
		a.fileOpsBusy[keys[i]] = true
	}
	cx := a.cx
	go func() {
		err := work()
		cx.Post(func() {
			for _, key := range keys {
				delete(a.fileOpsBusy, key)
			}
			publish(err)
		})
	}()
	return true
}

// A save must not start against the old path while an asynchronous move is
// pending. The caller has already refused any save currently in progress.
func (a *app) holdFileEditors(path string) func() {
	var held []*editorFile
	if a.editor != nil {
		path = filepath.Clean(path)
		for _, f := range a.editor.files.GetUntracked() {
			if !f.file.target.remote() && (f.Path == path || strings.HasPrefix(f.Path, path+string(filepath.Separator))) {
				f.busy.Set(true)
				held = append(held, f)
			}
		}
	}
	return func() {
		for _, f := range held {
			f.busy.Set(false)
		}
	}
}
