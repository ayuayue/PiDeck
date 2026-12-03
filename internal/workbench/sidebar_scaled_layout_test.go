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

func TestSidebarKeepsScaledNavigationReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, width := range []core.Points{240, 292, 400} {
			t.Run(fmt.Sprintf("font%g/width%g", scale, width), func(t *testing.T) {
				a, screen := scaledSidebarFixture(t, scale, width)
				for _, height := range []core.Points{640, 520} {
					for _, more := range []bool{false, true} {
						t.Run(fmt.Sprintf("height%g/more=%t", height, more), func(t *testing.T) {
							screen.Resize(960, height)
							if a.railMoreOpen.GetUntracked() != more {
								screen.Focus("id:rail-more")
								screen.Press("id:rail-more")
							}
							screen.Settle()
							panel := screen.Find("id:sidebar-panel").Bounds()
							controls := []string{"rail-new-session", "rail-search", "rail-more"}
							if more {
								controls = append(controls, "rail-review", "rail-agents", "rail-tasks", "rail-workflows", "rail-favorites")
							}
							controls = append(controls, "rail-tab-activity", "rail-tab-chat", "rail-tab-projects")
							for _, id := range controls {
								screen.Focus("id:" + id)
								sidebarControlFits(t, screen.Find("id:"+id), screen.Find("id:rail-header-scroll").Bounds())
							}
							list := screen.Find("id:rail-content-scroll").Bounds()
							if list.Size.Height < viewkit.PanelLineHeight*core.Points(scale) ||
								list.Origin.Y+list.Size.Height > screen.Find("id:sidebar-footer").Bounds().Origin.Y+1 {
								t.Errorf("sidebar lost a complete row or overlaps its footer: list=%v panel=%v", list, panel)
							}
							for _, selector := range []string{"id:project-row", "id:session-row >> nth=0"} {
								screen.ScrollIntoView(selector)
								control := screen.Find(selector)
								sidebarControlFits(t, control, panel)
								bounds := control.Bounds()
								if bounds.Origin.Y < list.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > list.Origin.Y+list.Size.Height+1 {
									t.Errorf("sidebar cannot reveal a complete list row: row=%v viewport=%v", bounds, list)
								}
							}
							menu := screen.Find("id:session-more-menu >> nth=0").Bounds()
							if menu.Origin.X+menu.Size.Width > list.Origin.X+list.Size.Width-viewkit.PanelInset+1 {
								t.Errorf("sidebar row action overlaps the scrollbar gutter: menu=%v list=%v", menu, list)
							}
							fixed := screen.Find("id:rail-tab-projects").Bounds()
							footer := screen.Find("id:sidebar-footer").Bounds()
							before := screen.QueryMounted("id:session-row")[0].Bounds()
							screen.Scroll("id:session-row >> nth=0", 180)
							if after := screen.QueryMounted("id:session-row")[0].Bounds(); after.Origin.Y >= before.Origin.Y {
								t.Errorf("sidebar list did not scroll: before=%v after=%v", before, after)
							}
							if got := screen.Find("id:rail-tab-projects").Bounds(); got != fixed {
								t.Errorf("scrolling projects moved the sidebar navigation: before=%v after=%v", fixed, got)
							}
							if got := screen.Find("id:sidebar-footer").Bounds(); got != footer {
								t.Errorf("scrolling projects moved the sidebar footer: before=%v after=%v", footer, got)
							}
							screen.ScrollIntoView("id:project-more")
							sidebarControlFits(t, screen.Find("id:project-more"), panel)
							screen.Focus("id:rail-tab-activity")
							screen.Key("return")
							if a.railTab.GetUntracked() != railTabActivity {
								t.Error("keyboard activation did not select the activity column")
							}
							screen.Focus("id:rail-tab-projects")
							screen.Key("return")
							screen.WaitFor("id:project-row", 5*time.Second)
							screen.ScrollIntoView("id:project-row")
							if scale == 2 && more {
								shot(screen, fmt.Sprintf("ui-audit/sidebar-scaled-width-%g-height-%g", width, height))
							}
						})
					}
				}
			})
		}
	}
}

func scaledSidebarFixture(t *testing.T, scale float32, width core.Points) (*app, *nsgotest.App) {
	t.Helper()
	home, project := t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "fr-FR")
	t.Setenv("PATH", t.TempDir())
	cfg := config{Version: configVersion, Theme: "light", Language: "fr-FR", SidebarOpen: true,
		ScanPi: false, AutoModelCatalog: false, PiExecutable: filepath.Join(home, "missing-pi"),
		Workspaces: []workspaceCfg{{Path: project, Name: strings.Repeat("Projet avec un nom très long ", 5), Expanded: true}}}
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
			a.railWidth.Set(width)
			a.railTab.Set(railTabProjects)
			ws := a.workspaceOf(project)
			ws.piLoaded = true
			var sessions []*session
			for i := 0; i < 12; i++ {
				s := a.blankSession(fmt.Sprintf("sidebar-layout-%d", i), ws, fmt.Sprintf("Conversation %d avec un titre très long", i))
				s.updated.Set(a.cx.Now())
				sessions = append(sessions, s)
			}
			ws.Sessions.Set(sessions)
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
	screen.WaitFor("id:session-row >> nth=0", 5*time.Second)
	return a, screen
}

func sidebarControlFits(t *testing.T, control *nsgotest.View, panel core.Bounds) {
	t.Helper()
	bounds := control.Bounds()
	if bounds.Size.Width <= 0 || bounds.Size.Height <= 0 || bounds.Origin.X < panel.Origin.X-1 || bounds.Origin.Y < panel.Origin.Y-1 ||
		bounds.Origin.X+bounds.Size.Width > panel.Origin.X+panel.Size.Width+1 || bounds.Origin.Y+bounds.Size.Height > panel.Origin.Y+panel.Size.Height+1 {
		t.Errorf("sidebar control escapes its panel: label=%q control=%v panel=%v", control.Props.Label, bounds, panel)
	}
	var check func(*nsgotest.View)
	check = func(node *nsgotest.View) {
		if len(node.Children) == 0 && node.Text != "" {
			text := node.Bounds()
			if text.Size.Width <= 0 || text.Origin.X < bounds.Origin.X-1 || text.Origin.Y < bounds.Origin.Y-1 ||
				text.Origin.X+text.Size.Width > bounds.Origin.X+bounds.Size.Width+1 || text.Origin.Y+text.Size.Height > bounds.Origin.Y+bounds.Size.Height+1 {
				t.Errorf("sidebar control clips its label: label=%q control=%v text=%v", control.Props.Label, bounds, text)
			}
		}
		for _, child := range node.Children {
			check(child)
		}
	}
	check(control)
}
