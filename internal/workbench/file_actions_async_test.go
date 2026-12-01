//go:build !js && !android && !ios

package workbench

import (
	"archive/zip"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

func fileActionsTestApp(t *testing.T) (*app, func() func()) {
	t.Helper()
	h, next := editorIOTestHost(t)
	cx := h.cx
	a := &app{
		cx: cx, st: &store{dir: t.TempDir()}, editor: h,
		files: newFileTree(cx), git: newGitRepo(cx), toaster: ui.NewToaster(cx),
		fileOpTitle: core.NewSignal(cx, ""), fileOpText: core.NewSignal(cx, ""),
		fileOpOpen: core.NewSignal(cx, false), confirmOpen: core.NewSignal(cx, false),
		confirmHead: core.NewSignal(cx, ""), confirmBody: core.NewSignal(cx, ""),
		confirmWhy: core.NewSignal(cx, ""), settings: core.NewSignal(cx, false),
		settingsTab: core.NewSignal(cx, "data"), startedAt: time.Unix(0, 0),
		diagnosticsExporting: core.NewSignal(cx, false),
	}
	return a, next
}

// Hold the real worker's completion and execute a later graph callback.
// Disk fixtures and the queue establish ordering; disk speed is irrelevant.
func fileActionsUIBarrier(t *testing.T, a *app, next func() func()) {
	t.Helper()
	ran := false
	a.cx.Post(func() { ran = true })
	next()()
	if !ran {
		t.Fatal("a subsequent UI callback could not run while completion was held")
	}
}

func TestFileRenamePublishesOnPost(t *testing.T) {
	a, next := fileActionsTestApp(t)
	root := t.TempDir()
	from, to := filepath.Join(root, "old.txt"), filepath.Join(root, "new.txt")
	if err := os.WriteFile(from, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	a.editor.openFile(root, from)
	next()()
	a.renameFileNode(from)
	a.fileOpText.Set(filepath.Base(to))
	a.confirmFileName()
	if got := a.editor.activeFile().Path; got != from {
		t.Fatalf("rename published before its worker completion: path=%q", got)
	}
	complete := next()
	f := a.editor.activeFile()
	if !f.busy.GetUntracked() {
		t.Fatal("the old editor path was not reserved during rename")
	}
	f.Text.Set("saved after rename")
	f.Dirty.Set(true)
	a.editor.save(f)
	fileActionsUIBarrier(t, a, next)
	complete()
	if f.busy.GetUntracked() {
		t.Fatal("rename completion did not release the editor")
	}
	if got := a.editor.activeFile().Path; got != to {
		t.Fatalf("rename completion path=%q, want %q", got, to)
	}
	data, err := os.ReadFile(to)
	if err != nil || string(data) != "keep" {
		t.Fatalf("renamed contents=%q, error=%v", data, err)
	}
	a.editor.save(f)
	next()()
	data, err = os.ReadFile(to)
	if err != nil || string(data) != "saved after rename" || f.Dirty.GetUntracked() {
		t.Fatalf("save after rename contents=%q, dirty=%v, error=%v", data, f.Dirty.GetUntracked(), err)
	}
}

func TestTrashFilePublishesOnPost(t *testing.T) {
	a, next := fileActionsTestApp(t)
	path := filepath.Join(t.TempDir(), "note.txt")
	if err := os.WriteFile(path, []byte("recoverable"), 0o600); err != nil {
		t.Fatal(err)
	}
	a.trashFile(path)
	a.confirm()
	if len(a.diagSnapshot()) != 0 {
		t.Fatal("trash action published its toast synchronously")
	}
	complete := next()
	a.trashFile(path)
	if a.confirmOpen.GetUntracked() || a.confirmFn != nil {
		t.Fatal("a duplicate trash entry reopened confirmation during a pending move")
	}
	fileActionsUIBarrier(t, a, next)
	complete()
	files, err := os.ReadDir(filepath.Join(a.st.dir, "trash", "files"))
	if err != nil || len(files) != 1 {
		t.Fatalf("trash contents=%v, error=%v", files, err)
	}
	data, err := os.ReadFile(filepath.Join(a.st.dir, "trash", "files", files[0].Name()))
	if err != nil || string(data) != "recoverable" {
		t.Fatalf("trashed contents=%q, error=%v", data, err)
	}
	if len(a.diagSnapshot()) != 1 {
		t.Fatal("trash completion did not publish success")
	}
}

func TestDiagnosticExportPublishesOnPost(t *testing.T) {
	a, next := fileActionsTestApp(t)
	a.cfg.PluginSettings = map[string]string{"fixture/lang": "before", "fixture/apiKey": "private"}
	a.diagPath = filepath.Join(a.st.dir, "fixture.log")
	if err := os.WriteFile(a.diagPath, []byte("fixture log\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	a.exportDiagnostics()
	if len(a.diagSnapshot()) != 0 {
		t.Fatal("diagnostic export published its result synchronously")
	}
	// The worker owns bytes captured at the press, including a deep copy
	// of plugin settings, rather than reading mutable config on a goroutine.
	a.cfg.PluginSettings["fixture/lang"] = "after"
	a.diagPath = filepath.Join(a.st.dir, "missing.log")
	a.exportDiagnostics()
	if !a.diagnosticsExporting.GetUntracked() {
		t.Fatal("diagnostic export guard cleared before publication")
	}
	complete := next()
	fileActionsUIBarrier(t, a, next)
	complete()
	paths, err := filepath.Glob(filepath.Join(a.st.dir, "exports", "diagnostics-*.zip"))
	if err != nil || len(paths) != 1 {
		t.Fatalf("diagnostic archives=%v, error=%v", paths, err)
	}
	zr, err := zip.OpenReader(paths[0])
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	entries := map[string]string{}
	for _, f := range zr.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, readErr := io.ReadAll(r)
		closeErr := r.Close()
		if readErr != nil || closeErr != nil {
			t.Fatalf("read %s: %v, close: %v", f.Name, readErr, closeErr)
		}
		entries[f.Name] = string(data)
	}
	if cfg := entries["config.json"]; !strings.Contains(cfg, `"fixture/lang": "before"`) ||
		strings.Contains(cfg, "after") || strings.Contains(cfg, "private") {
		t.Fatalf("diagnostic config did not preserve the redacted snapshot: %s", cfg)
	}
	if entries["app.log"] != "fixture log\n" {
		t.Fatalf("diagnostic log=%q", entries["app.log"])
	}
}

func fileActionsSettingsZip(t *testing.T, path, name string) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	w, err := zw.Create(name)
	if err == nil {
		_, err = w.Write([]byte("fixture"))
	}
	zipErr, closeErr := zw.Close(), f.Close()
	if err != nil || zipErr != nil || closeErr != nil {
		t.Fatalf("write fixture ZIP: %v, zip close: %v, file close: %v", err, zipErr, closeErr)
	}
}

func TestSettingsImportPreflightPublishesOnPost(t *testing.T) {
	a, next := fileActionsTestApp(t)
	path := filepath.Join(t.TempDir(), "settings.zip")
	fileActionsSettingsZip(t, path, "prompts/fixture.md")
	a.importSettings(path)
	if a.confirmOpen.GetUntracked() {
		t.Fatal("settings ZIP preflight opened the overwrite dialog synchronously")
	}
	complete := next()
	fileActionsUIBarrier(t, a, next)
	complete()
	if !a.confirmOpen.GetUntracked() || a.confirmFn == nil {
		t.Fatal("settings preflight did not publish the overwrite confirmation")
	}
	if _, err := os.Stat(filepath.Join(a.st.dir, "prompts", "fixture.md")); !os.IsNotExist(err) {
		t.Fatalf("preflight restored settings before confirmation: %v", err)
	}
}

func TestFileCreatePostsSuccessAndFailure(t *testing.T) {
	for _, kind := range []string{"file", "folder"} {
		for _, fail := range []bool{false, true} {
			name := kind + "/success"
			if fail {
				name = kind + "/missing-parent"
			}
			t.Run(name, func(t *testing.T) {
				a, next := fileActionsTestApp(t)
				a.editor = nil // This regression isolates creation from editor loading.
				dir := t.TempDir()
				if fail {
					dir = filepath.Join(dir, "missing")
				}
				if kind == "file" {
					a.newFileIn(dir)
				} else {
					a.newFolderIn(dir)
				}
				a.fileOpText.Set("created")
				a.confirmFileName()
				a.confirmFileName()
				if a.fileOpAction != nil || len(a.fileOpsBusy) != 1 || len(a.diagSnapshot()) != 0 {
					t.Fatal("creation did not reserve a single worker before publication")
				}
				complete := next()
				fileActionsUIBarrier(t, a, next)
				complete()
				if len(a.fileOpsBusy) != 0 {
					t.Fatal("creation completion left its guard set")
				}
				info, err := os.Stat(filepath.Join(dir, "created"))
				if fail {
					if !os.IsNotExist(err) || len(a.diagSnapshot()) != 1 {
						t.Fatalf("failed creation: stat=%v, diagnostics=%v", err, a.diagSnapshot())
					}
				} else if err != nil || info.IsDir() != (kind == "folder") {
					t.Fatalf("created entry=%v, error=%v", info, err)
				}
			})
		}
	}
}

func TestIgnorePathAllowsUIWhileWritesWait(t *testing.T) {
	a, next := fileActionsTestApp(t)
	root := t.TempDir()
	a.files.root.Set(root)
	first, second := filepath.Join(root, "first.txt"), filepath.Join(root, "second.txt")
	gitignoreWriteMu.Lock()
	locked := true
	defer func() {
		if locked {
			gitignoreWriteMu.Unlock()
		}
	}()
	a.ignorePath(first)
	a.ignorePath(first)
	a.ignorePath(second)
	// Neither actual read/modify/write can finish until the lock opens.
	// This posted UI callback must still run while both workers wait.
	fileActionsUIBarrier(t, a, next)
	if len(a.fileOpsBusy) != 2 || len(a.diagSnapshot()) != 0 {
		t.Fatal("ignore requests were duplicated or published before disk completion")
	}
	locked = false
	gitignoreWriteMu.Unlock()
	firstDone, secondDone := next(), next()
	firstDone()
	secondDone()
	data, err := os.ReadFile(filepath.Join(root, ".gitignore"))
	if err != nil || strings.Count(string(data), "first.txt\n") != 1 ||
		strings.Count(string(data), "second.txt\n") != 1 {
		t.Fatalf("concurrent ignore contents=%q, error=%v", data, err)
	}
	if len(a.fileOpsBusy) != 0 {
		t.Fatal("ignore completion left a pending path")
	}
}

func TestFileMoveFailureReleasesEditor(t *testing.T) {
	for _, trash := range []bool{false, true} {
		name := "rename-collision"
		if trash {
			name = "trash-destination-error"
		}
		t.Run(name, func(t *testing.T) {
			a, next := fileActionsTestApp(t)
			root := t.TempDir()
			path := filepath.Join(root, "note.txt")
			if err := os.WriteFile(path, []byte("original"), 0o600); err != nil {
				t.Fatal(err)
			}
			a.editor.openFile(root, path)
			next()()
			f := a.editor.activeFile()
			if trash {
				if err := os.WriteFile(filepath.Join(a.st.dir, "trash"), nil, 0o600); err != nil {
					t.Fatal(err)
				}
				a.trashFile(path)
				a.confirm()
			} else {
				if err := os.WriteFile(filepath.Join(root, "exists.txt"), []byte("keep"), 0o600); err != nil {
					t.Fatal(err)
				}
				a.renameFileNode(path)
				a.fileOpText.Set("exists.txt")
				a.confirmFileName()
			}
			if !f.busy.GetUntracked() {
				t.Fatal("move did not hold editor saves")
			}
			complete := next()
			fileActionsUIBarrier(t, a, next)
			complete()
			data, err := os.ReadFile(path)
			if f.busy.GetUntracked() || len(a.fileOpsBusy) != 0 ||
				f.Path != path || err != nil || string(data) != "original" || len(a.diagSnapshot()) != 1 {
				t.Fatalf("failed move: path=%q busy=%v guard=%v disk=%q error=%v", f.Path,
					f.busy.GetUntracked(), a.fileOpsBusy, data, err)
			}
		})
	}
}

func TestSettingsPreflightRejectsStaleResults(t *testing.T) {
	for _, oldFails := range []bool{false, true} {
		for _, oldFirst := range []bool{false, true} {
			name := "old-success"
			if oldFails {
				name = "old-error"
			}
			if oldFirst {
				name += "/old-first"
			} else {
				name += "/latest-first"
			}
			t.Run(name, func(t *testing.T) {
				a, next := fileActionsTestApp(t)
				path := filepath.Join(t.TempDir(), "settings.zip")
				oldPath := filepath.Join(t.TempDir(), "old.zip")
				fileActionsSettingsZip(t, path, "prompts/latest.md")
				if !oldFails {
					fileActionsSettingsZip(t, oldPath, "prompts/old.md")
				}
				a.importSettings(oldPath)
				old := next()
				a.importSettings(path)
				latest := next()
				if oldFirst {
					old()
					if a.confirmOpen.GetUntracked() || len(a.diagSnapshot()) != 0 {
						t.Fatal("old preflight changed UI while the latest selection was pending")
					}
				}
				latest()
				if !a.confirmOpen.GetUntracked() {
					t.Fatal("latest selection did not open overwrite confirmation")
				}
				a.confirmOpen.Set(false)
				if !oldFirst {
					old()
				}
				if a.confirmOpen.GetUntracked() || len(a.diagSnapshot()) != 0 {
					t.Fatal("old preflight reopened confirmation or reported a stale failure")
				}
			})
		}
	}
}

func TestSettingsPreflightDropsClosedSource(t *testing.T) {
	for _, closeSource := range []string{"page", "page-reopened", "section", "section-reopened", "scope"} {
		t.Run(closeSource, func(t *testing.T) {
			a, next := fileActionsTestApp(t)
			a.settings.Set(true)
			path := filepath.Join(t.TempDir(), "settings.zip")
			fileActionsSettingsZip(t, path, "prompts/fixture.md")
			a.importSettings(path)
			complete := next()
			switch closeSource {
			case "page":
				a.settings.Set(false)
			case "page-reopened":
				a.settings.Set(false)
				a.settings.Set(true)
			case "section":
				a.settingsTab.Set("general")
			case "section-reopened":
				a.settingsTab.Set("general")
				a.settingsTab.Set("data")
			case "scope":
				a.cx.Dispose()
			}
			complete()
			if a.confirmOpen.GetUntracked() || len(a.diagSnapshot()) != 0 {
				t.Fatal("preflight published after its source closed")
			}
		})
	}
}

func TestDiagnosticExportFailureReleasesBusyOnPost(t *testing.T) {
	a, next := fileActionsTestApp(t)
	if err := os.WriteFile(filepath.Join(a.st.dir, "exports"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	a.exportDiagnostics()
	if !a.diagnosticsExporting.GetUntracked() || len(a.diagSnapshot()) != 0 {
		t.Fatal("failed diagnostic export published before its worker result")
	}
	complete := next()
	fileActionsUIBarrier(t, a, next)
	complete()
	if a.diagnosticsExporting.GetUntracked() || len(a.diagSnapshot()) != 1 {
		t.Fatal("failed diagnostic export left its guard set or lost its error")
	}
}

func TestTrashFileChecksPendingSaveAtConfirmation(t *testing.T) {
	a, next := fileActionsTestApp(t)
	root := t.TempDir()
	path := filepath.Join(root, "note.txt")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	a.editor.openFile(root, path)
	next()()
	f := a.editor.activeFile()
	a.trashFile(path)
	f.Text.Set("pending save")
	f.Dirty.Set(true)
	a.editor.save(f)
	// Saving starts after the confirmation opens; its completion is held
	// in the real Post queue until the destructive callback has run.
	a.confirm()
	if len(a.fileOpsBusy) != 0 {
		t.Fatal("trash started a worker despite an in-flight editor save")
	}
	for i := 0; f.busy.GetUntracked() && i < 2; i++ {
		next()()
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "pending save" || f.busy.GetUntracked() {
		t.Fatalf("guarded file=%q, busy=%v, error=%v", data, f.busy.GetUntracked(), err)
	}
	if _, err := os.Stat(filepath.Join(a.st.dir, "trash")); !os.IsNotExist(err) {
		t.Fatalf("refused trash created a destination: %v", err)
	}
}

func TestSettingsPreflightRejectsUnsafeArchiveOnPost(t *testing.T) {
	a, next := fileActionsTestApp(t)
	path := filepath.Join(t.TempDir(), "unsafe.zip")
	fileActionsSettingsZip(t, path, "../escape.txt")
	a.importSettings(path)
	if a.confirmOpen.GetUntracked() || len(a.diagSnapshot()) != 0 {
		t.Fatal("invalid ZIP preflight published synchronously")
	}
	complete := next()
	fileActionsUIBarrier(t, a, next)
	complete()
	if a.confirmOpen.GetUntracked() || len(a.diagSnapshot()) != 1 {
		t.Fatal("invalid ZIP preflight failed to report its error without confirmation")
	}
	if _, err := os.Stat(filepath.Join(a.st.dir, "escape.txt")); !os.IsNotExist(err) {
		t.Fatalf("invalid ZIP wrote a file: %v", err)
	}
}
