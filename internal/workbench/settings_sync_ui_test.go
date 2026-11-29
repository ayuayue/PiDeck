//go:build !js && !android && !ios

package workbench

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func settingsSyncFixture(t *testing.T) (*nsgotest.App, *app) {
	t.Helper()
	st, err := newStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, st: st, settingsSync: core.NewSignal(cx, (*settingsSyncForm)(nil))}
		a.openSettingsSync()
		return a.settingsSyncDialog()
	}, nsgotest.Size(960, 640), nsgotest.Idiom(core.IdiomDesktop))
	return screen, a
}

func TestSettingsSyncEditingInvalidatesArchive(t *testing.T) {
	for _, field := range []string{"sync-file-id", "sync-token", "sync-password", "sync-folder"} {
		t.Run(field, func(t *testing.T) {
			screen, a := settingsSyncFixture(t)
			form := a.settingsSync.GetUntracked()
			screen.Post(func() {
				if field != "sync-folder" {
					form.kind.Set("gist")
				}
				form.id.Set("original-id")
				form.token.Set("original-token")
				form.password.Set("original password")
				form.archive = &zip.Reader{}
				form.fileCount.Set(1)
				form.status.Set("old archive ready")
			})
			screen.WaitFor("id:sync-restore", 5*time.Second)
			if field == "sync-folder" {
				dir := t.TempDir()
				screen.PickDirectories = func(nsgotest.DirectoryPick) []core.Directory {
					return []core.Directory{{Path: dir}}
				}
				screen.Press("id:sync-folder")
			} else {
				screen.Type("id:"+field, " changed")
			}
			screen.Settle()
			if form.archive != nil || form.fileCount.GetUntracked() != 0 || screen.Exists("id:sync-restore") {
				t.Fatal("changed source or password still offers the previous archive for restoration")
			}
			if form.status.GetUntracked() != "" {
				t.Fatal("changed source still claims that the old archive is ready")
			}
		})
	}
}

func syncPackageFixture(t *testing.T, dir string) {
	t.Helper()
	var data bytes.Buffer
	writer := zip.NewWriter(&data)
	file, err := writer.Create("prompts/source.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Write([]byte("source A")); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	blob, err := encryptSettings(data.Bytes(), "a sample passphrase")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := (settingsSyncTarget{kind: "folder", path: dir}).upload(t.Context(), blob); err != nil {
		t.Fatal(err)
	}
}

func TestSettingsSyncRejectsArchiveFromChangedSource(t *testing.T) {
	dir := t.TempDir()
	syncPackageFixture(t, dir)
	for _, change := range []string{"path", "id", "token", "password", "closed-form"} {
		t.Run(change, func(t *testing.T) {
			screen, a := settingsSyncFixture(t)
			form := a.settingsSync.GetUntracked()
			screen.Post(func() {
				form.path.Set(dir)
				form.password.Set("a sample passphrase")
				a.runSettingsSync(form, false)
			})
			screen.WaitUntil(5*time.Second, func() bool { return !form.busy.GetUntracked() })
			if form.archive == nil || form.fileCount.GetUntracked() != 1 {
				t.Fatalf("fixture did not decrypt: %s", form.status.GetUntracked())
			}
			started := false
			screen.Post(func() {
				switch change {
				case "path":
					form.path.Set(t.TempDir())
				case "id":
					form.id.Set("another-id")
				case "token":
					form.token.Set("another-token")
				case "password":
					form.password.Set("another passphrase")
				case "closed-form":
					a.closeSettingsSync()
					a.openSettingsSync()
				}
				a.restoreSyncedSettings(form)
				started = form.busy.GetUntracked()
			})
			screen.Settle()
			if started {
				t.Fatal("restore started for a source that no longer matches the current form")
			}
			if _, err := os.Stat(filepath.Join(a.st.dir, "prompts", "source.txt")); !os.IsNotExist(err) {
				t.Fatalf("stale archive wrote a file: %v", err)
			}
		})
	}
}

func TestSettingsSyncReadIgnoresChangedSource(t *testing.T) {
	dir := t.TempDir()
	syncPackageFixture(t, dir)
	screen, a := settingsSyncFixture(t)
	form := a.settingsSync.GetUntracked()
	screen.Post(func() {
		form.path.Set(dir)
		form.password.Set("a sample passphrase")
		a.runSettingsSync(form, false)
		// The source changes before any completion can be posted to the graph.
		form.path.Set(t.TempDir())
	})
	screen.WaitUntil(5*time.Second, func() bool { return !form.busy.GetUntracked() })
	if form.archive != nil || form.fileCount.GetUntracked() != 0 || screen.Exists("id:sync-restore") {
		t.Fatal("late decrypt result was published under another source")
	}
}
