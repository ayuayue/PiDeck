//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestRootKeepsComposerWhileResizing(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, panels := range []bool{false, true} {
			t.Run(fmt.Sprintf("font%g/panels=%t", scale, panels), func(t *testing.T) {
				home := t.TempDir()
				t.Setenv("PIDECK_V2_HOME", home)
				t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
				t.Setenv("PIDECK_V2_LANG", "fr-FR")
				t.Setenv("PATH", t.TempDir())
				cfg := config{Version: configVersion, Theme: "light", Language: "fr-FR", SidebarOpen: panels, DrawerOpen: panels,
					ScanPi: false, AutoModelCatalog: false, PiExecutable: filepath.Join(home, "missing-pi"),
					Workspaces: []workspaceCfg{{Path: t.TempDir(), Name: "Projet"}}}
				raw, err := json.Marshal(cfg)
				if err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
					t.Fatal(err)
				}
				var rootScope *core.Scope
				screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
					rootScope = cx.Child()
					return Root(rootScope)
				}, nsgotest.Size(960, 640), nsgotest.Environment(core.Environment{
					OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: "fr-FR", ReduceMotion: true,
				}))
				t.Cleanup(func() {
					done := make(chan struct{})
					screen.Post(func() { rootScope.Dispose(); close(done) })
					screen.WaitUntil(5*time.Second, func() bool {
						select {
						case <-done:
							return true
						default:
							return false
						}
					})
					configWrites.Wait()
					sessionDraftWrites.Wait()
				})
				screen.WaitFor("id:welcome-primary", 5*time.Second)
				screen.ScrollIntoView("id:welcome-primary")
				screen.Press("id:welcome-primary")
				const input = "id:composer"
				const draft = "Brouillon sans envoi"
				screen.WaitFor(input, 5*time.Second)
				screen.ScrollIntoView(input)
				screen.Type(input, draft)
				before := screen.Find(input)
				beforeID := before.ID
				if !before.Focused {
					t.Fatal("typing must focus the composer before resizing")
				}
				for _, size := range []core.Size{{Width: 960, Height: 520}, {Width: 1200, Height: 700}, {Width: 960, Height: 640}} {
					screen.Resize(size.Width, size.Height)
					after := screen.Find(input)
					if after.ID != beforeID || after.Text != draft || !after.Focused {
						t.Errorf("resizing to %v changed the composer: before=%v after=%v focused=%t text=%q", size, beforeID, after.ID, after.Focused, after.Text)
					}
				}
				screen.Type(input, " suite")
				if got := screen.Find(input); got.ID != beforeID || got.Text != draft+" suite" || !got.Focused {
					t.Errorf("continued typing lost the resized composer: before=%v after=%v focused=%t text=%q", beforeID, got.ID, got.Focused, got.Text)
				}
				if scale == 2 && panels {
					shot(screen, "ui-audit/composer-resize-draft")
				}
			})
		}
	}
}
