//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestWelcomeKeepsScaledActionsReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, project := range []bool{false, true} {
			for _, panels := range []bool{false, true} {
				t.Run(fmt.Sprintf("font%g/project=%t/panels=%t", scale, project, panels), func(t *testing.T) {
					a, screen := welcomeLayoutFixture(t, scale, project, panels)
					for _, height := range []core.Points{640, 520} {
						t.Run(fmt.Sprintf("height%g", height), func(t *testing.T) {
							screen.Resize(960, height)
							ids := []string{"welcome-primary", "welcome-chat", "welcome-secondary"}
							if project {
								ids = append(ids, "welcome-add-project")
							}
							for _, id := range ids {
								screen.ScrollIntoView("id:" + id)
								welcomeActionFits(t, screen.Find("id:"+id), screen.Find("id:welcome").Bounds())
							}
							if scale == 2 && panels {
								screen.ScrollIntoView("id:welcome-actions")
								shot(screen, fmt.Sprintf("ui-audit/welcome-actions-project-%t-height-%g", project, height))
							}
							if project {
								titles := screen.QueryMounted("id:welcome-projects >> text:" + apptext.T("项目"))
								if len(titles) != 1 || titles[0].Bounds().Size.Width <= 0 {
									t.Error("the add-project action consumed the project heading")
								}
								for _, ws := range a.workspaces.GetUntracked() {
									if !ws.Chat {
										selector := "id:welcome-project-" + ws.key()
										screen.ScrollIntoView(selector)
										welcomeActionFits(t, screen.Find(selector), screen.Find("id:welcome").Bounds())
									}
								}
							} else if len(screen.Query("id:welcome-projects")) != 0 {
								t.Error("a welcome screen without projects must not show project actions")
							}
							if scale == 2 && panels && project {
								shot(screen, fmt.Sprintf("ui-audit/welcome-projects-height-%g", height))
							}
						})
					}
					screen.Focus("id:welcome-chat")
					screen.Key("return")
					screen.WaitFor("id:chat-start", 5*time.Second)
					onNativeUI(t, screen, a, func() {
						s := a.active()
						if s == nil {
							t.Error("the welcome chat action did not select a session")
						} else if ws := a.workspaceFor(s.Target, s.WS); ws == nil || !ws.Chat {
							t.Error("the welcome chat action did not select the chat folder")
						}
					})
				})
			}
		}
	}
}

func welcomeLayoutFixture(t *testing.T, scale float32, project, panels bool) (*app, *nsgotest.App) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "fr-FR")
	t.Setenv("PATH", t.TempDir())
	cfg := config{Version: configVersion, Theme: "light", Language: "fr-FR", SidebarOpen: panels, DrawerOpen: panels,
		ScanPi: false, AutoModelCatalog: false, PiExecutable: filepath.Join(home, "missing-pi")}
	if project {
		cfg.Workspaces = []workspaceCfg{{Path: t.TempDir(), Name: strings.Repeat("Projet avec un nom très long ", 5)}}
	}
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
	screen.WaitFor("id:welcome-primary", 5*time.Second)
	return a, screen
}

func welcomeActionFits(t *testing.T, control *nsgotest.View, viewport core.Bounds) {
	t.Helper()
	bounds := control.Bounds()
	if bounds.Size.Width <= 0 || bounds.Size.Height <= 0 || bounds.Origin.X < viewport.Origin.X-1 || bounds.Origin.Y < viewport.Origin.Y-1 ||
		bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 ||
		bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
		t.Errorf("welcome action escapes its scroll viewport: label=%q control=%v viewport=%v", control.Props.Label, bounds, viewport)
	}
	var check func(*nsgotest.View)
	check = func(node *nsgotest.View) {
		if len(node.Children) == 0 && node.Text != "" {
			text := node.Bounds()
			if text.Size.Width <= 0 || text.Origin.X < bounds.Origin.X-1 || text.Origin.Y < bounds.Origin.Y-1 ||
				text.Origin.X+text.Size.Width > bounds.Origin.X+bounds.Size.Width+1 || text.Origin.Y+text.Size.Height > bounds.Origin.Y+bounds.Size.Height+1 {
				t.Errorf("welcome action clips its label: label=%q control=%v text=%v", control.Props.Label, bounds, text)
			}
		}
		for _, child := range node.Children {
			check(child)
		}
	}
	check(control)
}
