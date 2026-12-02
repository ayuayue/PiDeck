//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/crashlog"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestDisposedStartupDoesNotAcknowledgeCrash(t *testing.T) {
	fakeProviders(t)
	dir := t.TempDir()
	st, err := newStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	st.edit(func(c *config) { c.ScanPi = false; c.AutoModelCatalog = false })
	if _, err := crashlog.WriteReport(dir, "isolated crash", nil); err != nil {
		t.Fatal(err)
	}
	h, next := editorIOTestHost(t)
	called := false
	loadAppStore(h.cx, dir, func(*appStoreResult) { called = true })
	publish := next()
	h.cx.Dispose()
	publish()
	if called || readConfig(t, dir).CrashSeen != "" {
		t.Fatal("closing startup acknowledged a crash notice that was never shown")
	}
}

func TestStartupUsesPreparedCrashReport(t *testing.T) {
	for _, kind := range []string{"unseen", "seen", "missing", "invalid-directory"} {
		t.Run(kind, func(t *testing.T) {
			fakeProviders(t)
			t.Setenv("PATH", t.TempDir())
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_HOME", dir)
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			st, err := newStore(dir)
			if err != nil {
				t.Fatal(err)
			}
			st.edit(func(c *config) {
				c.ScanPi = false
				c.AutoModelCatalog = false
				c.PiExecutable = filepath.Join(dir, "missing-pi")
				if kind == "seen" {
					c.CrashSeen = "latest.log"
				}
			})
			reports := crashlog.Dir(dir)
			latest := filepath.Join(reports, "latest.log")
			at := time.Unix(1700000000, 0)
			if kind == "unseen" || kind == "seen" {
				if err := os.MkdirAll(reports, 0o700); err != nil {
					t.Fatal(err)
				}
				for name, stamp := range map[string]time.Time{"old.log": at.Add(-time.Hour), "latest.log": at} {
					path := filepath.Join(reports, name)
					if err := os.WriteFile(path, []byte("isolated crash report"), 0o600); err != nil {
						t.Fatal(err)
					}
					if err := os.Chtimes(path, stamp, stamp); err != nil {
						t.Fatal(err)
					}
				}
			} else if kind == "invalid-directory" {
				if err := os.WriteFile(reports, []byte("not a directory"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			h, next := editorIOTestHost(t)
			var prepared *appStoreResult
			loadAppStore(h.cx, dir, func(result *appStoreResult) { prepared = result })
			publish := next()
			if kind == "unseen" && readConfig(t, dir).CrashSeen != "" {
				t.Fatal("reading a report acknowledged it before the UI accepted the result")
			}
			if kind == "unseen" || kind == "seen" {
				if err := os.RemoveAll(reports); err != nil {
					t.Fatal(err)
				}
			}
			publish()
			if prepared == nil || prepared.err != nil {
				t.Fatal("startup preparation did not finish")
			}
			if kind == "unseen" || kind == "seen" {
				if prepared.crash.path != latest || !prepared.crash.at.Equal(at) {
					t.Fatal("startup worker did not preserve the latest crash report snapshot")
				}
			} else if prepared.crash.path != "" {
				t.Fatal("unreadable crash directory did not retain its empty fallback")
			}
			var a *app
			var scope *core.Scope
			built := make(chan struct{})
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				scope = cx.Child()
				ready := core.NewSignal(scope, (*app)(nil))
				scope.Post(func() {
					a = newAppWithStore(scope, prepared)
					ready.Set(a)
					close(built)
				})
				return core.Dynamic(func(*core.Scope) core.Node {
					if app := ready.Get(); app != nil {
						return app.rootView()
					}
					return core.Text{Content: "preparing isolated crash notice"}
				})
			}, nsgotest.Size(1000, 700))
			t.Cleanup(func() {
				done := make(chan struct{})
				screen.Post(func() { scope.Dispose(); close(done) })
				screen.WaitUntil(5*time.Second, func() bool {
					select {
					case <-done:
						return true
					default:
						return false
					}
				})
				configWrites.Wait()
				sessionDraftWrites.Wait()
			})
			screen.WaitUntil(5*time.Second, func() bool {
				select {
				case <-built:
					return true
				default:
					return false
				}
			})
			if kind == "unseen" {
				screen.WaitFor("text:上次运行崩溃过", 5*time.Second)
				configWrites.Wait()
				if a.cfg.CrashSeen != "latest.log" || prepared.store.config().CrashSeen != "latest.log" || readConfig(t, dir).CrashSeen != "latest.log" {
					t.Fatal("accepted crash notice did not persist its acknowledgement")
				}
			} else if screen.Exists("text:上次运行崩溃过") {
				t.Fatal("a missing or acknowledged report showed a duplicate notice")
			}
		})
	}
}
