//go:build !js && !android && !ios

package workbench

import "testing"

func TestSettingsImportReadsPublishOnPost(t *testing.T) {
	for _, edited := range []bool{false, true} {
		name := "current"
		if edited {
			name = "edited"
		}
		t.Run(name, func(t *testing.T) {
			a, screen, _ := lookFixture(t, "system", "")
			_, archive := importedSettingsArchive(t, false)
			complete := holdFormCompletion(t, screen, a, func() {
				a.organization.Set(sessionOrganization{})
				a.prompts.Set(nil)
				a.openSettingsSync()
				form := a.settingsSync.GetUntracked()
				form.archive, form.archiveSource = archive, form.source()
				a.restoreSyncedSettings(form)
			})
			if len(a.organization.GetUntracked().Groups) != 0 || len(a.prompts.GetUntracked()) != 0 {
				t.Fatal("import reads published before worker completion")
			}
			if edited {
				screen.Post(func() {
					a.organization.Set(sessionOrganization{Version: 1, Groups: map[string]string{"new": "New"}})
					a.prompts.Set([]promptItem{{ID: "new", Title: "New", Body: "New"}})
				})
				screen.Settle()
			}
			complete()
			if edited {
				if a.organization.GetUntracked().Groups["new"] != "New" || len(a.prompts.GetUntracked()) != 1 || a.prompts.GetUntracked()[0].ID != "new" {
					t.Fatal("delayed read replaced subsequent changes")
				}
			} else {
				if a.organization.GetUntracked().Groups["worker-session"] != "restored-group" {
					t.Fatal("imported organization not published")
				}
				found := false
				for _, p := range a.prompts.GetUntracked() {
					if p.Title == "Restored worker prompt" {
						found = true
					}
				}
				if !found {
					t.Fatal("imported prompt not published")
				}
			}
		})
	}
}
