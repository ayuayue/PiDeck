//go:build windows

package workbench

// Opening local paths in this machine's file manager. The shell is handed the
// path itself: a file: URL depends on a handler for the file scheme, and a
// machine without one opens nothing at all — silently, because the shell
// accepted the request. Explorer is started as a normal window, never as a
// hidden child.

import (
	"os"
	"os/exec"

	"github.com/nsgo-dev/nsgo/ui"
	"golang.org/x/sys/windows"
)

// openInFileManager shows path in whatever Windows opens folders with.
func (a *app) openInFileManager(path string) {
	if err := openFolderPath(path); err != nil {
		a.toast(ui.ToastError, "打不开文件夹", err.Error())
	}
}

// revealInFileManager shows path's folder with path selected.
func (a *app) revealInFileManager(path string) {
	if err := revealPath(path); err != nil {
		a.toast(ui.ToastError, "打不开位置", err.Error())
	}
}

// openFolderPath has the shell open path, falling back to Explorer itself:
// either way the window comes up in front of the app.
func openFolderPath(path string) error {
	if _, err := os.Stat(path); err != nil {
		return err
	}
	err := shellOpen(path)
	if err == nil || startExplorer(path) == nil {
		return nil
	}
	return err
}

// revealPath shows path's folder with path selected.
func revealPath(path string) error {
	if _, err := os.Stat(path); err != nil {
		return err
	}
	// /select takes the whole path quoted; a path has no quotes of its own.
	return startExplorer(`/select,"` + path + `"`)
}

// shellOpen opens path with the verb Windows associates with it.
func shellOpen(path string) error {
	verb, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	target, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	if err := windows.ShellExecute(0, verb, target, nil, nil, windows.SW_SHOWNORMAL); err != nil {
		return err
	}
	return nil
}

// startExplorer starts explorer.exe with args. The window it opens is a
// normal one: a child started hidden opens nothing.
func startExplorer(args ...string) error {
	cmd := exec.Command("explorer.exe", args...)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
