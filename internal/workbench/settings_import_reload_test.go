//go:build !js && !android && !ios

package workbench

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
)

func importedSettingsArchive(t *testing.T, invalid bool) (string, *zip.Reader) {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	entries := []struct{ name, content string }{
		{sessionOrganizationFile, `{"version":1,"groups":{"worker-session":"restored-group"}}`},
		{"prompts/worker.json", `{"name":"Worker pack","prompts":[{"title":"Restored worker prompt","body":"Restored body"}]}`},
	}
	if invalid {
		entries = append(entries, struct{ name, content string }{"config.json", "{invalid"})
	}
	for _, entry := range entries {
		file, err := writer.Create(entry.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write([]byte(entry.content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	data := bytes.Clone(buffer.Bytes())
	path := filepath.Join(t.TempDir(), "settings.zip")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	return path, reader
}

func TestSettingsImportPublishesWorkerReadSnapshot(t *testing.T) {
	for _, source := range []string{"zip", "sync"} {
		for _, invalid := range []bool{false, true} {
			name := source + "/success"
			if invalid {
				name = source + "/failure"
			}
			t.Run(name, func(t *testing.T) {
				fakeProviders(t)
				a, screen, dir := lookFixture(t, "light", "")
				path, archive := importedSettingsArchive(t, invalid)
				before := sessionOrganization{Version: 1, Groups: map[string]string{"worker-session": "before"}}
				screen.Post(func() {
					a.organization.Set(before)
					a.prompts.Set([]promptItem{{ID: "before", Title: "Before", Body: "Keep"}})
				})
				screen.Settle()
				var form *settingsSyncForm
				posts := make(chan func(), 2)
				next := func() func() {
					t.Helper()
					select {
					case fn := <-posts:
						return fn
					case <-time.After(5 * time.Second):
						t.Fatal("settings import worker did not post within 5s")
						return nil
					}
				}
				run := func(fn func()) {
					screen.Post(func() { a.cx.Batch(fn) })
					screen.Settle()
				}
				screen.Post(func() {
					if source == "sync" {
						a.openSettingsSync()
						form = a.settingsSync.GetUntracked()
						form.archive, form.archiveSource = archive, form.source()
					}
					original := a.cx
					gate := core.NewRoot(core.RootOptions{Post: func(fn func()) { posts <- fn }})
					original.Cleanup(gate.Dispose)
					a.cx = gate
					defer func() { a.cx = original }()
					if source == "zip" {
						a.importSettings(path)
					} else {
						a.restoreSyncedSettings(form)
					}
				})
				screen.Settle()
				if source == "zip" {
					// Preflight and restore share the captured Post scope.
					run(next())
					screen.WaitFor("id:confirm-ok", 5*time.Second)
					screen.Post(a.confirm)
					screen.Settle()
				}
				completion := next()
				complete := func() { run(completion) }
				if a.organization.GetUntracked().Groups["worker-session"] != "before" || a.prompts.GetUntracked()[0].ID != "before" {
					t.Fatal("import published file data before its UI completion")
				}
				if !invalid {
					// The worker has already read these files. Removing them before
					// publication detects any disk reread in the UI callback.
					for _, rel := range []string{sessionOrganizationFile, "prompts/worker.json"} {
						if err := os.Remove(filepath.Join(dir, filepath.FromSlash(rel))); err != nil {
							t.Fatal(err)
						}
					}
				}
				complete()
				if invalid {
					if a.organization.GetUntracked().Groups["worker-session"] != "before" || a.prompts.GetUntracked()[0].ID != "before" {
						t.Fatal("failed restore replaced the current file data")
					}
					if source == "sync" && (a.settingsSync.GetUntracked() != form || form.busy.GetUntracked() || form.status.GetUntracked() == "") {
						t.Fatal("failed sync restore did not retain its form and error")
					}
					return
				}
				if got := a.organization.GetUntracked().Groups["worker-session"]; got != "restored-group" {
					t.Fatalf("organization was reread on the graph: group=%q", got)
				}
				found := false
				for _, prompt := range a.prompts.GetUntracked() {
					found = found || (prompt.ID == "worker:0" && prompt.Title == "Restored worker prompt" && prompt.Body == "Restored body")
				}
				if !found {
					t.Fatalf("prompt snapshot was lost at publication: %+v", a.prompts.GetUntracked())
				}
				if source == "sync" && a.settingsSync.GetUntracked() != nil {
					t.Fatal("successful sync restore left its form open")
				}
			})
		}
	}
}
