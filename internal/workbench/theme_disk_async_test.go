//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestThemeDeletePublishesAfterDisk(t *testing.T) {
	for _, fail := range []bool{false, true} {
		name := "success"
		if fail {
			name = "failure"
		}
		t.Run(name, func(t *testing.T) {
			a, screen, home := lookFixture(t, "system", "")
			path := filepath.Join(home, "themes", "team.json")
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(`{"id":"team","name":"Team"}`), 0o600); err != nil {
				t.Fatal(err)
			}
			screen.Post(a.reloadAddons)
			screen.WaitUntil(5*time.Second, func() bool { return a.themeSpec("user:team") != nil })
			spec := *a.themeSpec("user:team")
			screen.Post(func() { a.setTheme(spec.ID) })
			if fail {
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
			}
			complete := holdFormCompletion(t, screen, a, func() { a.deleteTheme(spec); a.confirm() })
			if got := a.theme.GetUntracked(); got != spec.ID {
				t.Fatalf("theme changed before completion: %q", got)
			}
			screen.Post(func() { a.deleteTheme(spec) })
			screen.Settle()
			if a.confirmOpen.GetUntracked() {
				t.Fatal("duplicate delete reopened confirmation")
			}
			complete()
			if fail {
				if got := a.theme.GetUntracked(); got != spec.ID {
					t.Fatalf("failed delete changed theme: %q", got)
				}
			} else {
				screen.WaitUntil(5*time.Second, func() bool { return a.themeSpec(spec.ID) == nil })
				if got := a.theme.GetUntracked(); got != "system" {
					t.Fatalf("deleted active theme did not fall back: %q", got)
				}
				entries, err := os.ReadDir(filepath.Join(home, "trash", "files"))
				if err != nil || len(entries) != 1 {
					t.Fatalf("trash=%v error=%v", entries, err)
				}
			}
			if a.fileOperationPending(path) {
				t.Fatal("completion left theme path reserved")
			}
		})
	}
}

func TestThemeExportPublishesAfterDisk(t *testing.T) {
	a, screen, home := lookFixture(t, "system", "")
	complete := holdFormCompletion(t, screen, a, a.exportTheme)
	dir := filepath.Join(home, "themes")
	if !a.fileOperationPending(dir) {
		t.Fatal("export did not reserve theme directory")
	}
	screen.Post(a.exportTheme)
	screen.Settle()
	entries, err := os.ReadDir(dir)
	exported := 0
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), "exported-") && strings.HasSuffix(entry.Name(), ".json") {
			exported++
		}
	}
	if err != nil || exported != 1 {
		t.Fatalf("export files=%v error=%v; want one exported theme", entries, err)
	}
	complete()
	if a.fileOperationPending(dir) {
		t.Fatal("export completion left directory reserved")
	}
}
