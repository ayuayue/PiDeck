//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

const auditSessionTitle = "会话的完整标题用于核对窄侧栏中的截断边界和相邻操作"

func navigationAuditFixture(t *testing.T, dark bool, content func(*app, *workspace, *session) core.Node) (*nsgotest.App, *app, *workspace, *session) {
	t.Helper()
	home, project := t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	theme := "light"
	if dark {
		theme = "dark"
	}
	raw, err := json.Marshal(config{Version: configVersion, Theme: theme, ScanPi: false, AutoModelCatalog: false,
		Workspaces: []workspaceCfg{{Path: project, Name: strings.Repeat("长项目名", 12)}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	var built *app
	var ws *workspace
	var s *session
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = newApp(cx)
		ws = built.workspaceOf(project)
		ws.piLoaded = true
		s = built.blankSession("audit-session", ws, auditSessionTitle)
		s.askPending.Set(1)
		built.tabs.Set([]string{s.ID})
		built.activeID.Set(s.ID)
		return core.View{TestID: "audit-root", Style: core.Style{Width: core.Pt(260), Padding: core.All(8), Gap: 4},
			Children: []core.Node{content(built, ws, s)}}
	}, nsgotest.Size(360, 900), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, Dark: dark}))
	t.Cleanup(sessionDraftWrites.Wait)
	t.Cleanup(built.closeDiag)
	return screen, built, ws, s
}

func auditDisclosure(a *app, s *session, toggle func()) core.Node {
	return a.sessionRowWith(func() *session { return s }, sessionRowOpts{kids: 1, reserve: true,
		open: func() bool { return false }, toggle: toggle})
}

func TestNavigationAuditKeyboardFocus(t *testing.T) {
	for _, dark := range []bool{false, true} {
		t.Run(fmt.Sprintf("dark=%t", dark), func(t *testing.T) {
			screen, built, _, s := navigationAuditFixture(t, dark, func(a *app, ws *workspace, s *session) core.Node {
				var rows []projectDragRowRef
				run := toolRun{CallID: "audit-tool", Name: "read", Action: "读取", Detail: "audit.txt", Output: "内容", Status: chat.Completed}
				return core.View{Style: core.Style{Gap: 4}, Children: []core.Node{
					a.newSessionButton(), a.searchField(), a.railTabBar(), a.railMore(),
					auditDisclosure(a, s, func() {}), a.piSessionRow(s),
					a.workspaceBlock(func() *workspace { return ws }, &rows), a.tab(a.cx, func() string { return s.ID }),
					a.pressIcon(lucide.Copy, "审计图标", 24, 12, nil, func() {}, "audit-icon"),
					a.modelMenu(s, s.modelOpen), a.projectMenu(s, s.projectOpen), a.toolRow(s, func() toolRun { return run }),
				}}
			})
			selectors := []string{"id:rail-new-session", "id:rail-search", "id:rail-tab-projects", "id:rail-more",
				"id:session-row", "id:session-toggle-audit-session", "id:pi-session-row-audit-session", "id:project-row", "id:project-new-session", "id:tab",
				"label:关闭标签页", "id:audit-icon", "id:model-picker", "id:project-chip", "label:读取 audit.txt"}
			if !dark {
				screen.Post(func() { built.activeID.Set("") })
			}
			for _, selector := range selectors {
				t.Run(selector, func(t *testing.T) {
					screen.Focus(selector) // Non-input controls are reached by real Tab traversal.
					v := screen.Find(selector)
					if !v.Focused || v.Style.Outline.Width != 2 || v.Style.Outline.Color != ui.ColorsOf(built.cx).Info() {
						t.Errorf("%s keyboard focus = %t, ring = %+v; want themed 2pt ring", selector, v.Focused, v.Style.Outline)
					}
					before := v.Frame
					screen.Key("shift+tab")
					if got := screen.Find(selector); got.Focused || got.Style.Outline.Width != 0 || got.Frame != before {
						t.Errorf("%s retained a ring or moved after reverse Tab: focused=%t ring=%+v frame=%v -> %v", selector, got.Focused, got.Style.Outline, before, got.Frame)
					}
				})
			}
			screen.Focus("label:读取 audit.txt")
			screen.Key("return")
			if !s.toolOpen(s.ID+"/tool/audit-tool", false) {
				t.Fatal("Return did not open the focused real tool row")
			}
		})
	}
}

func TestNavigationAuditPopupKeyboardFocus(t *testing.T) {
	screen, built, ws, s := navigationAuditFixture(t, false, func(a *app, _ *workspace, s *session) core.Node {
		s.models.Set([]modelInfo{{ID: "audit-model", Provider: "audit"}})
		return core.View{Children: []core.Node{a.modelMenu(s, s.modelOpen), a.projectMenu(s, s.projectOpen),
			a.sessionMoreMenu(func() *session { return s })}}
	})
	assertRing := func(selector string) {
		t.Helper()
		screen.Focus(selector)
		v := screen.Find(selector)
		if !v.Focused || v.Style.Outline.Width != 2 || v.Style.Outline.Color != ui.ColorsOf(built.cx).Info() {
			shot(screen, "ui-audit/navigation-popup-focus-failure")
			t.Errorf("popup %s lacks a themed keyboard ring: focused=%t ring=%+v bounds=%v enabled=%v", selector, v.Focused, v.Style.Outline, v.Bounds(), screen.Enabled(selector))
		}
	}
	// Open the real popovers without starting a model refresh or agent.
	screen.Post(func() { s.modelOpen.Set(true) })
	screen.Settle()
	for _, selector := range []string{"label:audit-model", "label:收藏模型", "id:model-refresh"} {
		assertRing(selector)
	}
	screen.Post(func() { s.modelOpen.Set(false); s.projectOpen.Set(true) })
	screen.Settle()
	for _, selector := range []string{"label:" + ws.label(), "label:添加项目"} {
		assertRing(selector)
	}
	screen.Post(func() { s.projectOpen.Set(false) })
	screen.Settle()
	screen.Focus("id:session-more-menu")
	screen.Key("return")
	assertRing("label:重命名")
}

func auditActionBounds(t *testing.T, screen *nsgotest.App, selector string) core.Bounds {
	t.Helper()
	b := screen.Find(selector).Bounds()
	if b.Size.Width < viewkit.PanelActionSize || b.Size.Height < viewkit.PanelActionSize {
		t.Errorf("%s hit area = %v, want at least %v x %v", selector, b, viewkit.PanelActionSize, viewkit.PanelActionSize)
	}
	return b
}

func auditEdgePresses(screen *nsgotest.App, selector string, check func()) {
	b := screen.Find(selector).Bounds()
	for _, point := range []core.Point{{X: 1, Y: b.Size.Height / 2}, {X: b.Size.Width - 1, Y: b.Size.Height / 2}} {
		screen.PressAt(selector, point)
		check()
	}
}

func TestNavigationAuditDisclosureHitArea(t *testing.T) {
	var toggles int
	screen, built, _, s := navigationAuditFixture(t, false, func(a *app, _ *workspace, s *session) core.Node {
		return auditDisclosure(a, s, func() { toggles++ })
	})
	auditActionBounds(t, screen, "id:session-toggle-audit-session")
	shot(screen, "ui-audit/navigation-hit-areas")
	screen.Post(func() { built.activeID.Set("") })
	auditEdgePresses(screen, "id:session-toggle-audit-session", func() {
		if built.activeID.GetUntracked() != "" {
			t.Fatal("disclosure edge selected its parent session")
		}
	})
	if toggles != 2 {
		t.Fatalf("edge presses toggled %d times, want 2", toggles)
	}
	row, toggle := screen.Find("id:session-row").Bounds(), screen.Find("id:session-toggle-audit-session").Bounds()
	screen.PressAt("id:session-row", core.Point{X: toggle.Origin.X - row.Origin.X + toggle.Size.Width + 2, Y: row.Size.Height / 2})
	if built.activeID.GetUntracked() != s.ID || toggles != 2 {
		t.Fatal("press beside the disclosure did not exclusively select the session")
	}
	title := screen.Find("text:" + auditSessionTitle)
	more := auditActionBounds(t, screen, "id:session-more-menu")
	if title.Bounds().Origin.X < toggle.Origin.X+toggle.Size.Width || title.Bounds().Origin.X+title.Bounds().Size.Width > more.Origin.X || title.MaxLines != 1 || title.Ellipsize != core.EllipsizeTail {
		t.Fatalf("narrow session title overlaps an action or loses ellipsis: title=%v toggle=%v more=%v", title.Bounds(), toggle, more)
	}
}

func TestNavigationAuditTabCloseHitArea(t *testing.T) {
	screen, built, _, s := navigationAuditFixture(t, false, func(a *app, _ *workspace, s *session) core.Node {
		return a.tab(a.cx, func() string { return s.ID })
	})
	close := auditActionBounds(t, screen, "label:关闭标签页")
	title := screen.Find("text:" + auditSessionTitle)
	if title.Bounds().Origin.X+title.Bounds().Size.Width > close.Origin.X || title.Ellipsize != core.EllipsizeTail {
		t.Fatalf("tab title overlaps close action: title=%v close=%v", title.Bounds(), close)
	}
	for _, point := range []core.Point{{X: 1, Y: close.Size.Height / 2}, {X: close.Size.Width - 1, Y: close.Size.Height / 2}} {
		screen.Post(func() { built.tabs.Set([]string{s.ID}); built.activeID.Set("") })
		screen.Settle()
		screen.PressAt("label:关闭标签页", point)
		if len(built.tabs.GetUntracked()) != 0 || built.activeID.GetUntracked() != "" {
			t.Fatalf("close edge %v: tabs=%v active=%q; want no tabs or parent selection", point, built.tabs.GetUntracked(), built.activeID.GetUntracked())
		}
	}
	screen.Post(func() { built.tabs.Set([]string{s.ID}); built.activeID.Set("") })
	screen.Settle()
	row := screen.Find("id:tab").Bounds()
	screen.PressAt("id:tab", core.Point{X: close.Origin.X - row.Origin.X - 2, Y: row.Size.Height / 2})
	if built.activeID.GetUntracked() != s.ID || len(built.tabs.GetUntracked()) != 1 {
		t.Fatal("press beside close did not exclusively select the tab")
	}
}

func TestNavigationAuditProjectActionHitArea(t *testing.T) {
	screen, built, ws, _ := navigationAuditFixture(t, false, func(a *app, ws *workspace, _ *session) core.Node {
		var rows []projectDragRowRef
		return a.workspaceBlock(func() *workspace { return ws }, &rows)
	})
	add := auditActionBounds(t, screen, "id:project-new-session")
	more := screen.Find("id:project-more-menu").Bounds()
	if add.Origin.X+add.Size.Width > more.Origin.X {
		t.Fatalf("project actions overlap: add=%v more=%v", add, more)
	}
	before := len(built.all)
	screen.Post(func() { ws.Expanded.Set(false) })
	screen.Settle()
	auditEdgePresses(screen, "id:project-new-session", func() {
		// Selecting the newly created session opens the project; a second
		// press on the parent would incorrectly fold it again.
		if !ws.Expanded.GetUntracked() || built.projectMoreOpen.GetUntracked() != "" {
			t.Fatalf("project new-session edge: expanded=%v menu=%q; want expanded with no adjacent menu", ws.Expanded.GetUntracked(), built.projectMoreOpen.GetUntracked())
		}
		screen.Post(func() { ws.Expanded.Set(false) })
		screen.Settle()
	})
	if len(built.all) != before+2 {
		t.Fatalf("edge presses created %d sessions, want 2", len(built.all)-before)
	}
	title := screen.Find("text:" + ws.label())
	if title.Bounds().Origin.X+title.Bounds().Size.Width > add.Origin.X || title.Ellipsize != core.EllipsizeMiddle || title.MaxLines != 1 {
		t.Fatalf("narrow project title overlaps actions or loses ellipsis: title=%v add=%v", title.Bounds(), add)
	}
	screen.Settle()
	screen.PressAt("id:project-more-menu", core.Point{X: 1, Y: 1})
	if built.projectMoreOpen.GetUntracked() != ws.key() || len(built.all) != before+2 || ws.Expanded.GetUntracked() {
		t.Fatal("adjacent menu edge created a session or toggled the project")
	}
}

func TestNavigationAuditMicroTypography(t *testing.T) {
	screen, _, ws, s := navigationAuditFixture(t, false, func(a *app, ws *workspace, s *session) core.Node {
		ws.Target = target{Kind: targetSSH, Host: "audit-host"}
		s.Target = ws.Target
		var rows []projectDragRowRef
		return core.View{Children: []core.Node{a.piSessionRow(s), auditDisclosure(a, s, func() {}),
			a.workspaceBlock(func() *workspace { return ws }, &rows), a.projectMenu(s, s.projectOpen)}}
	})
	for _, selector := range []string{"text:" + filepath.Base(s.WS), "text:待确认", "text:SSH"} {
		for _, v := range screen.Query(selector) {
			if v.TextStyle.Font.Size != viewkit.PanelMicroSize {
				t.Errorf("%s font = %v, want PanelMicroSize %v", selector, v.TextStyle.Font.Size, viewkit.PanelMicroSize)
			}
		}
		if !screen.Exists(selector) {
			t.Errorf("required identification text missing: %s", selector)
		}
	}
	row := screen.Find("id:project-row").Bounds()
	chip := screen.Find("id:project-chip").Bounds()
	for _, badge := range screen.Query("text:SSH") {
		b := badge.Bounds()
		container := row
		if b.Origin.Y >= chip.Origin.Y {
			container = chip
		}
		if b.Origin.Y < container.Origin.Y || b.Origin.Y+b.Size.Height > container.Origin.Y+container.Size.Height || b.Origin.X+b.Size.Width > container.Origin.X+container.Size.Width {
			t.Errorf("target badge clipped: badge=%v container=%v", b, container)
		}
		for _, title := range screen.Query("text:" + ws.label()) {
			if title.Bounds().Origin.Y < b.Origin.Y+b.Size.Height && title.Bounds().Origin.Y+title.Bounds().Size.Height > b.Origin.Y {
				if title.Bounds().Origin.X+title.Bounds().Size.Width > b.Origin.X || title.Ellipsize != core.EllipsizeMiddle || title.MaxLines != 1 {
					t.Errorf("long project label overlaps its target badge or loses ellipsis: title=%v badge=%v", title.Bounds(), b)
				}
			}
		}
	}
	history, directory := screen.Find("id:pi-session-row-audit-session").Bounds(), screen.Find("text:"+filepath.Base(s.WS))
	if directory.Bounds().Origin.Y+directory.Bounds().Size.Height > history.Origin.Y+history.Size.Height || directory.Ellipsize != core.EllipsizeMiddle {
		t.Errorf("history directory clipped or loses ellipsis: directory=%v history=%v", directory.Bounds(), history)
	}
}

func TestNavigationAuditHeadingTypography(t *testing.T) {
	screen, _, _, _ := navigationAuditFixture(t, false, func(a *app, ws *workspace, _ *session) core.Node {
		return core.View{Children: []core.Node{a.chatHeader(ws), a.projectHeader(), a.railHeader("审计栏目", "1"), a.groupLabel("审计分组")}}
	})
	for _, label := range []string{"聊天", "项目", "审计栏目", "审计分组"} {
		v := screen.Find("text:" + label)
		if v.TextStyle.Font.Size != viewkit.PanelCaptionSize || v.TextStyle.Font.Weight != ui.Medium {
			t.Errorf("%s heading font = %v/%v, want caption %v/%v", label, v.TextStyle.Font.Size, v.TextStyle.Font.Weight, viewkit.PanelCaptionSize, ui.Medium)
		}
	}
	for _, selector := range []string{"id:chat-total", "id:project-total"} {
		if v := screen.Find(selector); v.TextStyle.Font.Size != viewkit.PanelMicroSize {
			t.Errorf("%s count font = %v, want micro %v", selector, v.TextStyle.Font.Size, viewkit.PanelMicroSize)
		}
	}
}
