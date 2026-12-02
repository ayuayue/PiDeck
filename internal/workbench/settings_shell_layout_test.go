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
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestSettingsShellKeepsScaledControlsReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, sidebar := range []bool{false, true} {
			for _, drawer := range []bool{false, true} {
				t.Run(fmt.Sprintf("font%g/sidebar=%t/drawer=%t", scale, sidebar, drawer), func(t *testing.T) {
					home, project := t.TempDir(), t.TempDir()
					t.Setenv("PIDECK_V2_HOME", home)
					t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
					t.Setenv("PIDECK_V2_LANG", "fr-FR")
					t.Setenv("PATH", t.TempDir())
					cfg := config{Version: configVersion, Theme: "light", Language: "fr-FR", SidebarOpen: sidebar,
						ScanPi: false, AutoModelCatalog: false, PiExecutable: filepath.Join(home, "missing-pi"),
						Workspaces: []workspaceCfg{{Path: project, Name: "Layout project", Expanded: true}}}
					raw, err := json.Marshal(cfg)
					if err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
						t.Fatal(err)
					}
					var a *app
					var appScope *core.Scope
					screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
						appScope = cx.Child()
						ready := core.NewSignal(cx, (*app)(nil))
						loadAppStore(appScope, home, func(prepared *appStoreResult) {
							a = newAppWithStore(appScope, prepared)
							a.reduceEffects.Set(true)
							a.settingsTab.Set("mcp")
							a.openPane(paneSettings)
							a.drawer.Set(drawer)
							a.drawerTab.Set("overview")
							ready.Set(a)
						})
						return core.Dynamic(func(*core.Scope) core.Node {
							if built := ready.Get(); built != nil {
								return built.view()
							}
							return core.View{Style: ui.FillRest}
						})
					}, nsgotest.Size(960, 640), nsgotest.Environment(core.Environment{
						OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: "fr-FR", ReduceMotion: true,
					}))
					t.Cleanup(func() {
						done := make(chan struct{})
						screen.Post(func() { appScope.Dispose(); close(done) })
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
					screen.WaitFor("id:settings-search", 5*time.Second)
					window := screen.Find("id:shell").Bounds()
					t.Logf("settings shell viewport: %v", window)
					input := screen.Find("id:settings-search")
					if input.Input.Content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
						t.Errorf("settings search clips a scaled input line: content=%v scale=%v", input.Input.Content, scale)
					}
					for _, selector := range []string{"id:settings-tab-mcp", "id:settings-tab-about"} {
						screen.ScrollIntoView(selector)
						settingsShellLabelFits(t, screen.Find(selector), window)
					}
					screen.Type("id:settings-search", "mcp")
					input = screen.Find("id:settings-search")
					id := input.ID
					searchBox := input.Parent.Bounds()
					clear := screen.Find("id:settings-clear").Bounds()
					if clear.Origin.X+clear.Size.Width > searchBox.Origin.X+searchBox.Size.Width+1 ||
						input.Bounds().Origin.X+input.Bounds().Size.Width > clear.Origin.X+1 {
						t.Errorf("settings search controls escape or overlap: input=%v clear=%v field=%v", input.Bounds(), clear, searchBox)
					}
					onNativeUI(t, screen, a, a.bumpSettings)
					if node := screen.Find("id:settings-search"); node.ID != id || node.Text != "mcp" || !node.Focused {
						t.Error("settings body refresh replaced or blurred its search input")
					}
					for _, result := range screen.Query("id:settings-search-results >> role:button") {
						settingsShellLabelFits(t, result, window)
					}
					footer := screen.Find("id:settings-done")
					settingsShellLabelFits(t, footer, window)
					refresh := screen.Find("label:" + apptext.T("重新检测"))
					settingsShellLabelFits(t, refresh, window)
					pane := screen.Find("id:pane-column").Bounds()
					for _, control := range []*nsgotest.View{footer, refresh} {
						bounds := control.Bounds()
						if bounds.Origin.X < pane.Origin.X || bounds.Origin.X+bounds.Size.Width > pane.Origin.X+pane.Size.Width {
							t.Errorf("settings action escapes its pane: action=%v pane=%v", bounds, pane)
						}
					}
					body := screen.Find("id:settings-page").Bounds()
					if body.Size.Height < viewkit.PanelLineHeight*core.Points(scale) || body.Origin.Y+body.Size.Height > footer.Bounds().Origin.Y+1 {
						t.Errorf("settings body lost its usable viewport: body=%v footer=%v", body, footer.Bounds())
					}
					screen.ScrollIntoView("id:mcp-edit-json")
					action := screen.Find("id:mcp-edit-json")
					settingsShellLabelFits(t, action, window)
					bounds := action.Bounds()
					if bounds.Origin.Y < body.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > body.Origin.Y+body.Size.Height+1 ||
						bounds.Origin.X+bounds.Size.Width > body.Origin.X+body.Size.Width-viewkit.PanelInset+1 {
						t.Errorf("settings cannot reveal a complete section action inside its viewport: action=%v body=%v", bounds, body)
					}
					if scale == 2 && sidebar && drawer {
						shot(screen, "ui-audit/settings-shell-large-font")
					}
					screen.Press("id:settings-clear")
					if field := screen.Find("id:settings-search"); field.ID != id || field.Text != "" || !field.Focused {
						t.Error("clearing settings search lost the input or its focus")
					}
					screen.Press("id:settings-done")
					screen.WaitForGone("id:settings", 5*time.Second)
				})
			}
		}
	}
}

func settingsShellLabelFits(t *testing.T, control *nsgotest.View, window core.Bounds) {
	t.Helper()
	bounds := control.Bounds()
	if bounds.Size.Width <= 0 || bounds.Size.Height <= 0 || bounds.Origin.X < window.Origin.X-1 || bounds.Origin.Y < window.Origin.Y-1 ||
		bounds.Origin.X+bounds.Size.Width > window.Origin.X+window.Size.Width+1 || bounds.Origin.Y+bounds.Size.Height > window.Origin.Y+window.Size.Height+1 {
		t.Errorf("settings control escapes its window: label=%q bounds=%v window=%v", control.Props.Label, bounds, window)
	}
	var check func(*nsgotest.View)
	check = func(node *nsgotest.View) {
		if len(node.Children) == 0 && node.Text != "" {
			text := node.Bounds()
			if text.Origin.X < bounds.Origin.X-1 || text.Origin.Y < bounds.Origin.Y-1 ||
				text.Origin.X+text.Size.Width > bounds.Origin.X+bounds.Size.Width+1 ||
				text.Origin.Y+text.Size.Height > bounds.Origin.Y+bounds.Size.Height+1 {
				t.Errorf("settings control clips its label: label=%q control=%v text=%v", control.Props.Label, bounds, text)
			}
		}
		for _, child := range node.Children {
			check(child)
		}
	}
	check(control)
}
