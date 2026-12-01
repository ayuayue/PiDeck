//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestAppStartupUsesPreparedFavoritesAndTasks(t *testing.T) {
	for _, kind := range []string{"valid", "legacy-favorites", "invalid-favorites", "invalid-tasks", "missing"} {
		t.Run(kind, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_HOME", dir)
			t.Setenv("PIDECK_V2_LANG", "")
			fakeProviders(t)
			language := apptext.CurrentLanguage()
			t.Cleanup(func() { apptext.SetLanguage(language) })
			st, err := newStore(dir)
			if err != nil {
				t.Fatal(err)
			}
			st.edit(func(c *config) {
				c.ScanPi, c.AutoModelCatalog, c.Language = false, false, "fr-FR"
			})
			favoritePath, taskPath := filepath.Join(dir, "favorites.json"), filepath.Join(dir, "tasks.json")
			if kind != "missing" {
				entries := []favoriteEntry{{ID: "saved", Kind: favoriteReply, Text: "Saved reply", CreatedAt: time.Unix(1700000000, 0)}}
				var favoriteValue any = favoritesFile{Version: 1, Entries: entries}
				if kind == "legacy-favorites" {
					favoriteValue = entries
				}
				raw, _ := json.Marshal(favoriteValue)
				if kind == "invalid-favorites" {
					raw = []byte("not json")
				}
				if err := os.WriteFile(favoritePath, raw, 0o600); err != nil {
					t.Fatal(err)
				}
				raw, _ = json.Marshal(tasksFile{Version: 1,
					Tasks: []*scheduledTask{nil, {ID: " task ", Name: "Disabled task", Prompt: "Never execute", Enabled: false}},
					Runs:  []taskRun{{ID: "old-run", TaskID: "task", Status: taskRunning, StartedAt: time.Unix(1700000000, 0)}},
				})
				if kind == "invalid-tasks" {
					raw = []byte("not json")
				}
				if err := os.WriteFile(taskPath, raw, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			h, next := editorIOTestHost(t)
			var prepared *appStoreResult
			loadAppStore(h.cx, dir, func(value *appStoreResult) { prepared = value })
			publish := next()
			// Removing the files after the worker finishes proves the graph
			// consumes prepared data instead of reading them again.
			if kind != "missing" {
				for _, path := range []string{favoritePath, taskPath} {
					if err := os.Remove(path); err != nil {
						t.Fatal(err)
					}
				}
			}
			publish()
			var a *app
			_ = nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newAppWithStore(cx, prepared)
				return core.Text{Content: "Prepared startup lists"}
			})
			t.Cleanup(func() {
				closeAllPi()
				configWrites.Wait()
				sessionDraftWrites.Wait()
				a.closeDiag()
			})
			wantFavorites := kind != "missing" && kind != "invalid-favorites"
			favorites := a.favoriteList()
			if wantFavorites && (len(favorites) != 1 || favorites[0].ID != "saved" || favorites[0].Text != "Saved reply") {
				t.Fatalf("startup reread or lost prepared favorites: %+v", favorites)
			}
			if !wantFavorites && len(favorites) != 0 {
				t.Fatalf("invalid or missing favorites did not degrade to empty: %+v", favorites)
			}
			tasks, runs := a.taskList(), a.taskRunList()
			wantTasks := kind != "missing" && kind != "invalid-tasks"
			if wantTasks {
				if len(tasks) != 1 || tasks[0].ID != "task" || tasks[0].Backend != "pi" || tasks[0].CreatedAt.IsZero() || tasks[0].Enabled {
					t.Fatalf("startup reread or failed to normalize prepared tasks: %+v", tasks)
				}
				if len(runs) != 1 || runs[0].Status != taskInterrupted || runs[0].EndedAt.IsZero() || runs[0].Error != apptext.T("应用在运行结束前退出") {
					t.Fatalf("prepared task restart status lost the selected language: %+v", runs)
				}
			} else if len(tasks) != 0 || len(runs) != 0 {
				t.Fatalf("invalid or missing tasks did not degrade to empty: tasks=%+v runs=%+v", tasks, runs)
			}
		})
	}
}
