//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nsgo-dev/nsgo/ui"
)

func TestAddonDirectoryOutlivesCommandView(t *testing.T) {
	st, err := newStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h, next := editorIOTestHost(t)
	a := &app{cx: h.cx, lifetime: h.cx.Context(), st: st, toaster: ui.NewToaster(h.cx)}
	view := h.cx.Child()
	// A missing target makes the Windows file opener report its normal
	// error before any shell call, so no file manager is launched here.
	missing := filepath.Join(st.dir, "missing-open-target")
	view.Post(func() { a.openAddonDirectory(missing) })
	next()()
	publish := next()
	if _, err := os.Stat(missing); !os.IsNotExist(err) {
		t.Fatalf("file-manager safety target unexpectedly exists: %v", err)
	}
	view.Dispose()
	publish()
	for _, event := range a.diagSnapshot() {
		if strings.Contains(event.Text, "打不开文件夹") {
			return
		}
	}
	t.Fatal("disposing the command view discarded an application-owned directory action")
}
