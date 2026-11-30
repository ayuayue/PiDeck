//go:build !js && !android && !ios

package workbench

// Checks the tab bar against a full bar: the focused tab (a session's or a
// pane's) is scrolled into sight, and every tab's dot says what its
// session is doing.

import (
	"fmt"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

// tabTabs returns the tab bar's tabs, left to right.
func tabTabs(t *testing.T, screen *nsgotest.App) []*nsgotest.View {
	t.Helper()
	return screen.Query("id:tab")
}

// inTabBar reports whether a tab shows inside the bar's viewport.
func inTabBar(screen *nsgotest.App, selector string) bool {
	bar := screen.Find("id:tab-bar").Bounds()
	tab := screen.Find(selector).Bounds()
	return tab.Size.Width > 0 && tab.Origin.X >= bar.Origin.X && tab.Origin.X+tab.Size.Width <= bar.Origin.X+bar.Size.Width
}

func TestTabBarRevealsTheFocusedTab(t *testing.T) {
	project := t.TempDir()
	built, screen := railFixture(t, project)
	screen.WaitFor("id:project-row", 5*time.Second)
	const tabs = 12
	screen.Post(func() {
		ws := built.workspaceOf(project)
		for i := 0; i < tabs; i++ {
			id := fmt.Sprintf("tab-%02d", i)
			s := built.blankSession(id, ws, fmt.Sprintf("会话 %02d", i))
			ws.Sessions.Update(func(list []*session) []*session { return append(list, s) })
			built.addTab(id)
		}
	})
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return len(tabTabs(t, screen)) == tabs
	})

	// The last tab opens: a full bar brings it into sight.
	screen.Post(func() { built.selectSession(built.byID[fmt.Sprintf("tab-%02d", tabs-1)]) })
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return inTabBar(screen, "id:tab >> nth="+fmt.Sprint(tabs-1))
	})

	// A pane's tab sits after the sessions': opening one shows it too.
	screen.Post(func() { built.openPane(paneSettings) })
	screen.WaitFor("id:pane-tab-settings", 5*time.Second)
	screen.WaitUntil(5*time.Second, func() bool { screen.Settle(); return inTabBar(screen, "id:pane-tab-settings") })
}

// TestTabLogosNameTheAgent checks an ACP tab opens with a mark before its
// title, the agent's own brand when the set knows it and a neutral glyph
// otherwise. pi is the default agent, so its tabs keep the title alone.
func TestTabLogosNameTheAgent(t *testing.T) {
	project := t.TempDir()
	built, screen := railFixture(t, project)
	screen.WaitFor("id:project-row", 5*time.Second)
	screen.Post(func() {
		ws := built.workspaceOf(project)
		pi := built.blankSession("logo-pi", ws, "pi 会话")
		known := built.blankSession("logo-known", ws, "已知 agent 会话")
		known.backend, known.acpPreset = "acp", "claude"
		unknown := built.blankSession("logo-unknown", ws, "未知 agent 会话")
		unknown.backend, unknown.acpPreset = "acp", "a-preset-the-set-lacks"
		ws.Sessions.Update(func(list []*session) []*session { return append(list, pi, known, unknown) })
		for _, s := range []*session{pi, known, unknown} {
			built.addTab(s.ID)
		}
	})
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return len(tabTabs(t, screen)) == 3
	})
	if screen.Exists("id:tab-logo-logo-pi") {
		t.Error("a pi tab has a logo; pi is the default agent and reads without one")
	}
	for _, id := range []string{"logo-known", "logo-unknown"} {
		if !screen.Exists("id:tab-logo-" + id) {
			t.Errorf("ACP tab %s has no logo; want a mark before its title", id)
			continue
		}
		if got := screen.Find("id:tab-logo-" + id).Bounds().Size; got.Width < 10 || got.Height < 10 {
			t.Errorf("tab %s logo = %v, want a 12-point mark", id, got)
		}
	}
}

func TestTabDotsSayWhatTheSessionIsDoing(t *testing.T) {
	project := t.TempDir()
	built, screen := railFixture(t, project)
	screen.WaitFor("id:project-row", 5*time.Second)
	type state struct {
		id     string
		title  string
		settle func(*session)
	}
	states := []state{
		{"dot-fresh", "没开过的会话", func(*session) {}},
		{"dot-starting", "启动中", func(s *session) { s.status.Set(statusStarting) }},
		{"dot-idle", "启动后空闲", func(s *session) { s.readySig.Set(true) }},
		{"dot-running", "正在运行", func(s *session) { s.readySig.Set(true); s.status.Set(statusRunning) }},
		{"dot-failed", "启动失败", func(s *session) { s.status.Set(statusFailed) }},
	}
	screen.Post(func() {
		ws := built.workspaceOf(project)
		for _, st := range states {
			s := built.blankSession(st.id, ws, st.title)
			st.settle(s)
			ws.Sessions.Update(func(list []*session) []*session { return append(list, s) })
			built.addTab(st.id)
		}
	})
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return len(tabTabs(t, screen)) == len(states)
	})

	// A dot follows a process: none for a session nothing has started, blue
	// while the agent comes up and once it is up, amber while it works, red
	// when it failed. A failure without a process stays visible in the rail
	// but has no tab dot.
	colors := ui.ColorsOf(built.cx)
	want := map[string]core.Color{
		"dot-fresh":    0,
		"dot-starting": colors.Info(),
		"dot-idle":     colors.Info(),
		"dot-running":  colors.Warn(),
		"dot-failed":   colors.Danger(),
	}
	for _, st := range states {
		if st.id == "dot-fresh" || st.id == "dot-failed" {
			if screen.Exists("id:tab-status-" + st.id) {
				t.Errorf("cold tab %s has a status dot", st.title)
			}
		} else if got := screen.Find("id:tab-status-" + st.id).Style.Background; got != want[st.id] {
			t.Errorf("tab %s dot = %v, want %v", st.title, got, want[st.id])
		}
		if got := screen.Find("id:session-status-" + st.id).Style.Background; got != want[st.id] {
			t.Errorf("row %s dot = %v, want %v", st.title, got, want[st.id])
		}
	}
}
