//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestStartupExtensionsPublishPreparedPaths(t *testing.T) {
	for _, userCopy := range []bool{false, true} {
		t.Run(map[bool]string{false: "bundled", true: "user-copy"}[userCopy], func(t *testing.T) {
			fakeProviders(t)
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_HOME", dir)
			st, err := newStore(dir)
			if err != nil {
				t.Fatal(err)
			}
			st.edit(func(c *config) { c.ScanPi = false; c.AutoModelCatalog = false })
			var userPath string
			if userCopy {
				userPath = filepath.Join(extensionsDir(), askExtensionName)
				if err := os.MkdirAll(filepath.Dir(userPath), 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(userPath, []byte("// user extension\n"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			oldAsk, oldRetry, oldSkill := askExtensionPath, retryExtensionPath, pideckSkillPath
			oldPaths := bundledExtensionPaths
			t.Cleanup(func() {
				askExtensionPath, retryExtensionPath, pideckSkillPath = oldAsk, oldRetry, oldSkill
				bundledExtensionPaths = oldPaths
			})
			beforePaths := slices.Clone(oldPaths)
			h, next := editorIOTestHost(t)
			var prepared *appStoreResult
			loadAppStore(h.cx, dir, func(result *appStoreResult) { prepared = result })
			publish := next()
			if prepared != nil || askExtensionPath != oldAsk || retryExtensionPath != oldRetry || pideckSkillPath != oldSkill || !reflect.DeepEqual(bundledExtensionPaths, beforePaths) {
				t.Fatal("extension worker published process paths before Post")
			}
			want := []string{"pi-deck-local-tools.ts", "pi-deck-retry-no-body.ts", "pi-deck-todo-state.ts"}
			if !userCopy {
				want = append(want, askExtensionName)
			}
			for _, name := range want {
				if _, err := os.Stat(filepath.Join(dir, "extensions", name)); err != nil {
					t.Fatalf("startup worker did not prepare %s: %v", name, err)
				}
			}
			if _, err := os.Stat(filepath.Join(piConfigDir(), "pideck-skills", "pideck-v2", "SKILL.md")); err != nil {
				t.Fatalf("startup worker did not prepare its skill: %v", err)
			}
			publish()
			if prepared == nil || prepared.err != nil {
				t.Fatalf("store result missing or failed: %v", prepared)
			}
			// UI publication must use the prepared paths without reinstalling files.
			if err := os.RemoveAll(filepath.Join(dir, "extensions")); err != nil {
				t.Fatal(err)
			}
			var a *app
			nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newAppWithStore(cx, prepared)
				return core.Text{Content: "prepared extensions"}
			})
			t.Cleanup(func() {
				closeAllPi()
				configWrites.Wait()
				sessionDraftWrites.Wait()
				a.closeDiag()
			})
			if a.localToolsExtension != filepath.Join(dir, "extensions", "pi-deck-local-tools.ts") || retryExtensionPath != filepath.Join(dir, "extensions", "pi-deck-retry-no-body.ts") || pideckSkillPath == "" || len(bundledExtensionPaths) != len(bundledExtensions()) {
				t.Fatal("UI lost the prepared extension or skill paths")
			}
			if userCopy {
				if askExtensionPath != "" {
					t.Error("UI injected the ask extension over pi's existing copy")
				}
				if data, err := os.ReadFile(userPath); err != nil || string(data) != "// user extension\n" {
					t.Error("startup replaced the user's existing extension")
				}
			} else if askExtensionPath != filepath.Join(dir, "extensions", askExtensionName) {
				t.Error("UI lost its prepared ask extension path")
			}
			if _, err := os.Stat(filepath.Join(dir, "extensions")); !os.IsNotExist(err) {
				t.Fatalf("UI retried extension disk installation: %v", err)
			}
		})
	}
}
