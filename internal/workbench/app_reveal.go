//go:build !js && !android && !ios

package workbench

// Showing a path in the file manager of the machine it is on. Which call
// opens it is the platform's business (app_reveal_windows.go and
// app_reveal_other.go): explorer.exe started as a hidden child opens no
// window, and a file: URL answers nothing on a machine without a handler
// for its scheme, which is what "the button does nothing" looked like. A
// WSL path becomes the Windows one the host can reach.

import (
	"fmt"
	"runtime"

	"github.com/nsgo-dev/nsgo/ui"
)

// openFolder opens a folder in the file manager of its machine.
func (a *app) openFolder(t target, path string) {
	if path == "" {
		return
	}
	shown, err := fileManagerPath(t, path)
	if err != nil {
		a.toast(ui.ToastError, "打不开文件夹", err.Error())
		return
	}
	a.openInFileManager(shown)
}

// revealFilePath shows a file's folder with the file selected.
func (a *app) revealFilePath(t target, path string) {
	if path == "" {
		return
	}
	shown, err := fileManagerPath(t, path)
	if err != nil {
		a.toast(ui.ToastError, "打不开位置", err.Error())
		return
	}
	a.revealInFileManager(shown)
}

// fileManagerPath is path as this host's file manager reaches it: a WSL
// path is the Windows one for its distribution, and an SSH host has no file
// manager here.
func fileManagerPath(t target, path string) (string, error) {
	switch t.Kind {
	case targetLocal:
		return path, nil
	case targetWSL:
		if runtime.GOOS != "windows" {
			return "", fmt.Errorf("WSL 只能在 Windows 上打开")
		}
		return windowsPath(path, t.Distro), nil
	}
	return "", fmt.Errorf("SSH 主机上的目录不能在这里打开")
}
