//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSettingsImportReadsPublishOnPost(t *testing.T) {
	for _, edited := range []bool{false, true} {
		name := "current"
		if edited {
			name = "edited"
		}
		t.Run(name, func(t *testing.T) {
			a, screen, home := lookFixture(t, "system", "")
			screen.Post(func() {
				a.organization.Set(sessionOrganization{})
				a.prompts.Set(nil)
			})
			screen.Settle()
			if err := os.WriteFile(filepath.Join(home, sessionOrganizationFile), []byte(`{"version":1,"groups":{"restored":"Group"}}`), 0o600); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(home, "prompts", "restored.json")
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(`{"prompts":[{"title":"Restored","body":"Body"}]}`), 0o600); err != nil {
				t.Fatal(err)
			}
			complete := holdFormCompletion(t, screen, a, a.reloadSettingsAfterImport)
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
				if a.organization.GetUntracked().Groups["restored"] != "Group" {
					t.Fatal("imported organization not published")
				}
				found := false
				for _, p := range a.prompts.GetUntracked() {
					if p.Title == "Restored" {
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
