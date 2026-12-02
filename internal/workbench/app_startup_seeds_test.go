//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestAddonDirectoryCommandsPrepareWithoutOpeningStaleApp(t *testing.T) {
	for _, command := range []string{"themes", "plugins"} {
		t.Run(command, func(t *testing.T) {
			st, err := newStore(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			h, next := editorIOTestHost(t)
			a := &app{cx: h.cx, st: st}
			if command == "themes" {
				a.openThemesDir()
			} else {
				a.openPluginsDir()
			}
			publish := next()
			if _, err := os.Stat(filepath.Join(st.dir, command)); err != nil {
				t.Fatalf("directory command did not finish background preparation: %v", err)
			}
			// Drop the app before publication; this must not launch a native
			// file manager after its owning application has gone away.
			a.st = nil
			h.cx.Dispose()
			publish()
		})
	}
}

func TestStartupSeedsArePreparedBeforeUI(t *testing.T) {
	for _, state := range []string{"fresh", "user-files", "empty-user-library"} {
		t.Run(state, func(t *testing.T) {
			fakeProviders(t)
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_HOME", dir)
			st, err := newStore(dir)
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("PATH", t.TempDir())
			st.edit(func(c *config) {
				c.ScanPi = false
				c.AutoModelCatalog = false
				c.PiExecutable = filepath.Join(dir, "missing-pi")
			})
			files := []string{"themes/example.json", "agents/example.json", "prompts/starter.json"}
			if state == "user-files" {
				for _, file := range files {
					path := filepath.Join(dir, filepath.FromSlash(file))
					if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(path, []byte("user data"), 0o600); err != nil {
						t.Fatal(err)
					}
				}
			} else if state == "empty-user-library" {
				if err := os.MkdirAll(filepath.Join(dir, "prompts"), 0o755); err != nil {
					t.Fatal(err)
				}
			}
			h, next := editorIOTestHost(t)
			var prepared *appStoreResult
			loadAppStore(h.cx, dir, func(result *appStoreResult) { prepared = result })
			publish := next()
			if prepared != nil {
				t.Fatal("startup seed worker published application state before Post")
			}
			for _, file := range files {
				data, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(file)))
				if file == "prompts/starter.json" && state == "empty-user-library" {
					if !os.IsNotExist(err) {
						t.Fatalf("startup seeded a user-owned empty prompt library: %v", err)
					}
					continue
				}
				if err != nil || len(data) == 0 {
					t.Fatalf("startup worker did not prepare %s: %v", file, err)
				}
				if state == "user-files" && string(data) != "user data" {
					t.Fatalf("startup replaced the user's %s", file)
				}
			}
			if info, err := os.Stat(filepath.Join(dir, "plugins")); err != nil || !info.IsDir() {
				t.Fatalf("startup did not prepare the plugin directory: %v", err)
			}
			publish()
			for _, folder := range []string{"themes", "agents", "plugins", "prompts"} {
				if err := os.RemoveAll(filepath.Join(dir, folder)); err != nil {
					t.Fatal(err)
				}
			}
			var a *app
			nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newAppWithStore(cx, prepared)
				return core.Text{Content: "prepared starter files"}
			})
			t.Cleanup(func() {
				closeAllPi()
				configWrites.Wait()
				sessionDraftWrites.Wait()
				a.closeDiag()
			})
			for _, folder := range []string{"themes", "agents", "plugins", "prompts"} {
				if _, err := os.Stat(filepath.Join(dir, folder)); !os.IsNotExist(err) {
					t.Fatalf("UI retried preparation of %s: %v", folder, err)
				}
			}
		})
	}
}
