//go:build !windows && !js && !android && !ios

package workbench

// Opening local paths in this machine's file manager. The host's shell does
// it: macOS and Linux open a file: URL with the same handler as a double
// click, and the driver reports whether one took it.

import (
	"github.com/nsgo-dev/nsgo/ui"
)

// openInFileManager shows path in this machine's file manager.
func (a *app) openInFileManager(path string) {
	a.cx.OpenURL(fileURL(path), func(opened bool) {
		if !opened {
			a.cx.Post(func() { a.toast(ui.ToastError, "打不开文件夹", path) })
		}
	})
}

// revealInFileManager shows path's folder with path selected.
func (a *app) revealInFileManager(path string) {
	a.cx.RevealFile(path, func(err error) {
		if err != nil {
			a.cx.Post(func() { a.toast(ui.ToastError, "打不开位置", err.Error()) })
		}
	})
}
