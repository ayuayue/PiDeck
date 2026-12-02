//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/crashlog"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func diagnosticCrashFiles(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(crashlog.Dir(dir), 0o755); err != nil {
		t.Fatal(err)
	}
	for i, name := range []string{"old.log", "latest.log"} {
		path := filepath.Join(crashlog.Dir(dir), name)
		if err := os.WriteFile(path, []byte("isolated crash"), 0o600); err != nil {
			t.Fatal(err)
		}
		at := time.Unix(1700000000+int64(i), 0)
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestDiagnosticsCrashPublishesPreparedSnapshot(t *testing.T) {
	dir := diagnosticCrashFiles(t)
	h, next := editorIOTestHost(t)
	var got *crashSnapshot
	loadCrashSnapshot(h.cx, dir, func(snapshot crashSnapshot) { got = &snapshot })
	if got != nil {
		t.Fatal("diagnostics read the crash directory before its background publication")
	}
	publish := next()
	if err := os.RemoveAll(crashlog.Dir(dir)); err != nil {
		t.Fatal(err)
	}
	publish()
	if got == nil || filepath.Base(got.path) != "latest.log" || got.count != 2 || !got.at.Equal(time.Unix(1700000001, 0)) {
		t.Fatalf("diagnostics lost the prepared crash snapshot: %+v", got)
	}
}

func TestDiagnosticsCrashDropsDisposedView(t *testing.T) {
	h, next := editorIOTestHost(t)
	called := false
	loadCrashSnapshot(h.cx, diagnosticCrashFiles(t), func(crashSnapshot) { called = true })
	publish := next()
	h.cx.Dispose()
	publish()
	if called {
		t.Fatal("closed diagnostics accepted a late crash read")
	}
}

func TestDiagnosticsCrashViewLoads(t *testing.T) {
	for _, kind := range []string{"reports", "missing", "invalid-directory"} {
		t.Run(kind, func(t *testing.T) {
			dir := t.TempDir()
			if kind == "reports" {
				dir = diagnosticCrashFiles(t)
			} else if kind == "invalid-directory" {
				if err := os.WriteFile(crashlog.Dir(dir), []byte("not a directory"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				cx.SetTheme(viewkit.Theme())
				a := &app{cx: cx, dataDir: dir, langRev: core.NewSignal(cx, 0)}
				return a.diagCrashGroup()
			}, nsgotest.Size(640, 480))
			if kind == "reports" {
				screen.WaitFor("id:crash-view", 5*time.Second)
				screen.WaitFor("id:crash-dir", 5*time.Second)
			} else {
				screen.WaitFor("text:"+apptext.T("还没有崩溃记录；panic 时自动写到数据目录的 crashes/。"), 5*time.Second)
				if len(screen.QueryMounted("id:crash-view")) != 0 {
					t.Fatal("missing crash reports offered an invalid file action")
				}
			}
		})
	}
}
