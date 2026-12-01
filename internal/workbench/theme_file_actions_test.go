//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
)

func themeFileActionsFixture(t *testing.T) (*app, func() func(), themeSpec) {
	t.Helper()
	a, next := fileActionsTestApp(t)
	cx := a.cx
	a.st.path = filepath.Join(a.st.dir, "config.json")
	a.st.c = &config{Theme: "user:fixture"}
	a.theme = core.NewSignal(cx, "user:fixture")
	a.themes = core.NewSignalFunc(cx, []themeSpec(nil), nil)
	a.plugins = core.NewSignalFunc(cx, []plugin(nil), nil)
	a.pluginArchive = core.NewSignalFunc(cx, pluginArchiveSnapshot{}, nil)
	a.settingsRev = core.NewSignal(cx, 0)
	a.boundKeys = map[string]bool{}
	path := filepath.Join(a.st.dir, "themes", "fixture.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	data := []byte(`{"id":"fixture","name":"Fixture","light":{"accent":"#334455"}}`)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	spec := themeSpec{ID: "user:fixture", Name: "Fixture", Source: path, Light: map[string]string{"accent": "#334455"}}
	a.themes.Set([]themeSpec{spec})
	t.Cleanup(configWrites.Wait)
	return a, next, spec
}

func TestThemeDeletePublishesOnPost(t *testing.T) {
	for _, mode := range []string{"selected", "selection-changed", "failure"} {
		t.Run(mode, func(t *testing.T) {
			a, next, spec := themeFileActionsFixture(t)
			if mode == "failure" {
				if err := os.WriteFile(filepath.Join(a.st.dir, "trash"), []byte("block destination"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			a.deleteTheme(spec)
			a.confirm()
			if a.theme.GetUntracked() != spec.ID || len(a.diagSnapshot()) != 0 {
				t.Fatal("theme deletion published selection or toast before its worker completed")
			}
			complete := next()
			a.deleteTheme(spec)
			if a.confirmOpen.GetUntracked() {
				t.Fatal("duplicate deletion reopened confirmation while the file was reserved")
			}
			if mode == "selection-changed" {
				a.theme.Set("dark")
			}
			fileActionsUIBarrier(t, a, next)
			complete()
			if a.fileOperationPending(spec.Source) {
				t.Fatal("deletion did not release its file reservation")
			}
			want := "system"
			if mode == "selection-changed" {
				want = "dark"
			} else if mode == "failure" {
				want = spec.ID
			}
			if got := a.theme.GetUntracked(); got != want {
				t.Fatalf("selected theme=%q, want %q", got, want)
			}
			_, err := os.Stat(spec.Source)
			if mode == "failure" {
				if err != nil || !strings.Contains(a.diagSnapshot()[0].Text, "删除主题失败") {
					t.Fatalf("failed deletion lost its file or feedback: stat=%v diagnostics=%+v", err, a.diagSnapshot())
				}
				return
			}
			if !os.IsNotExist(err) {
				t.Fatalf("deleted theme still exists: %v", err)
			}
			files, err := os.ReadDir(filepath.Join(a.st.dir, "trash", "files"))
			if err != nil || len(files) != 1 {
				t.Fatalf("trash files=%v error=%v", files, err)
			}
			refreshed := false
			a.pluginFilesReloaded = func() { refreshed = true }
			for range 8 {
				if refreshed {
					break
				}
				next()()
			}
			if !refreshed || a.themeSpec(spec.ID) != nil {
				t.Fatalf("deleted theme remains in the refreshed inventory: refreshed=%t themes=%+v", refreshed, a.themes.GetUntracked())
			}
		})
	}
}

func TestThemeDeleteProtectsEditorSave(t *testing.T) {
	a, next, spec := themeFileActionsFixture(t)
	a.editor.openFile(a.themesDir(), spec.Source)
	next()()
	f := a.editor.activeFile()
	a.deleteTheme(spec)
	a.confirm()
	if !f.busy.GetUntracked() {
		t.Fatal("pending move did not reserve the editor")
	}
	complete := next()
	f.Text.Set("new draft")
	f.Dirty.Set(true)
	a.editor.save(f)
	complete()
	if f.busy.GetUntracked() || !f.Dirty.GetUntracked() || f.Text.GetUntracked() != "new draft" {
		t.Fatalf("deletion completion changed the draft or kept the editor reserved: busy=%t dirty=%t text=%q pending=%t diagnostics=%+v", f.busy.GetUntracked(), f.Dirty.GetUntracked(), f.Text.GetUntracked(), a.fileOperationPending(spec.Source), a.diagSnapshot())
	}
	if _, err := os.Stat(spec.Source); !os.IsNotExist(err) {
		t.Fatalf("editor recreated the moved file: %v", err)
	}
	refreshed := false
	a.pluginFilesReloaded = func() { refreshed = true }
	for range 8 {
		if refreshed {
			break
		}
		next()()
	}
	if !refreshed {
		t.Fatal("deletion did not refresh themes")
	}
}

func TestThemeDeleteRejectsOngoingSave(t *testing.T) {
	a, next, spec := themeFileActionsFixture(t)
	a.editor.openFile(a.themesDir(), spec.Source)
	next()()
	f := a.editor.activeFile()
	a.deleteTheme(spec)
	f.busy.Set(true)
	a.confirm()
	if a.fileOperationPending(spec.Source) {
		t.Fatal("deletion started while the editor was saving")
	}
	if _, err := os.Stat(spec.Source); err != nil || a.theme.GetUntracked() != spec.ID {
		t.Fatalf("refused deletion changed the theme: error=%v theme=%q", err, a.theme.GetUntracked())
	}
}

func TestThemeExportFailurePublishesOnPost(t *testing.T) {
	a, next, spec := themeFileActionsFixture(t)
	if err := os.Remove(spec.Source); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(a.themesDir()); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(a.themesDir(), []byte("block export"), 0o600); err != nil {
		t.Fatal(err)
	}
	a.exportTheme()
	if len(a.diagSnapshot()) != 0 || !a.fileOperationPending(a.themesDir()) {
		t.Fatal("export failure was published synchronously or had no reservation")
	}
	complete := next()
	fileActionsUIBarrier(t, a, next)
	complete()
	if a.fileOperationPending(a.themesDir()) || a.theme.GetUntracked() != spec.ID {
		t.Fatal("failed export kept its reservation or changed the selected theme")
	}
	if events := a.diagSnapshot(); len(events) != 1 || !strings.Contains(events[0].Text, "导出主题失败") {
		t.Fatalf("failed export feedback=%+v", events)
	}
}

func TestThemeExportPublishesSnapshotOnPost(t *testing.T) {
	a, next, spec := themeFileActionsFixture(t)
	a.exportTheme()
	if len(a.diagSnapshot()) != 0 {
		t.Fatal("export reported success before worker completion")
	}
	complete := next()
	a.exportTheme() // the directory remains reserved until publication
	spec.Light["accent"] = "#aabbcc"
	a.theme.Set("dark")
	fileActionsUIBarrier(t, a, next)
	complete()
	refreshed := false
	a.pluginFilesReloaded = func() { refreshed = true }
	for range 8 {
		if refreshed {
			break
		}
		next()()
	}
	if !refreshed {
		t.Fatal("export did not refresh the inventory")
	}
	paths, err := filepath.Glob(filepath.Join(a.themesDir(), "exported-*.json"))
	if err != nil || len(paths) != 1 {
		t.Fatalf("exported files=%v error=%v", paths, err)
	}
	data, err := os.ReadFile(paths[0])
	var exported themeFile
	if err != nil || json.Unmarshal(data, &exported) != nil || exported.Name != "Fixture 副本" || exported.Light["accent"] != "#334455" {
		t.Fatalf("export did not keep the selected snapshot: data=%s error=%v", data, err)
	}
	if a.theme.GetUntracked() != "dark" {
		t.Fatal("export changed the current theme")
	}
}
