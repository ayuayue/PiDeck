//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func railSessionInView(screen *nsgotest.App, label string) bool {
	rows := screen.Query("id:rail-content-scroll >> role:button /^" + label + "$/")
	if len(rows) != 1 {
		return false
	}
	row := rows[0].Bounds()
	viewport := screen.Find("id:rail-content-scroll").Bounds()
	return row.Size.Height > 0 && row.Origin.Y >= viewport.Origin.Y &&
		row.Origin.Y+row.Size.Height <= viewport.Origin.Y+viewport.Size.Height
}

func TestTabSelectionRevealsRailSession(t *testing.T) {
	first, second := t.TempDir(), t.TempDir()
	built, screen := railFixture(t, first, second)
	waitProjects(t, screen, 2)
	screen.Post(func() {
		ws := built.workspaceOf(first)
		var list []*session
		for i := 0; i < 30; i++ {
			list = append(list, built.blankSession(fmt.Sprintf("rail-%02d", i), ws, fmt.Sprintf("前项目会话 %02d", i)))
		}
		ws.Sessions.Set(list)
		ws.Visible.Set(30)
		other := built.workspaceOf(second)
		target := built.blankSession("rail-target", other, "目标项目会话")
		other.Sessions.Set([]*session{target})
		built.addTab(list[0].ID)
		built.addTab(target.ID)
		built.selectSession(list[0])
	})
	screen.WaitFor("id:tab >> nth=1", 5*time.Second)
	if railSessionInView(screen, "目标项目会话") {
		t.Fatal("fixture target is already visible; expected overflowing project list")
	}
	screen.Press("id:tab >> nth=1")
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return railSessionInView(screen, "目标项目会话")
	})
	// Background changes leave a manually chosen scroll position alone.
	screen.ScrollTo("id:rail-content-scroll", core.Point{})
	screen.Post(func() { built.byID["rail-target"].title.Set("更新后的目标项目会话") })
	screen.Settle()
	if railSessionInView(screen, "更新后的目标项目会话") {
		t.Fatal("a background title update scrolled the rail back to the active session")
	}
	// Selecting an earlier tab scrolls back, including when its project was folded.
	screen.Post(func() { built.setProjectExpanded(built.workspaceOf(first), false) })
	screen.Press("id:tab >> nth=0")
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return railSessionInView(screen, "前项目会话 00")
	})
	// Re-selecting the same tab restores its location after manual scrolling.
	screen.ScrollTo("id:rail-content-scroll", core.Point{Y: 10000})
	screen.Press("id:tab >> nth=0")
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return railSessionInView(screen, "前项目会话 00")
	})
}

func TestRailRevealIncludesPagedGroupedChild(t *testing.T) {
	project := t.TempDir()
	built, screen := railFixture(t, project)
	waitProjects(t, screen, 1)
	screen.Post(func() {
		built.cfg.SessionSort = "name"
		ws := built.workspaceOf(project)
		var list []*session
		for i := 0; i < projectSessionPage+3; i++ {
			list = append(list, built.blankSession(fmt.Sprintf("paged-%02d", i), ws, fmt.Sprintf("分页会话 %02d", i)))
		}
		parent := list[len(list)-1]
		child := built.blankSession("paged-child", ws, "分页子会话")
		list = append(list, child)
		ws.Sessions.Set(list)
		built.organization.Set(sessionOrganization{
			Groups: map[string]string{parent.ID: "组/子组/末级", child.ID: "组/子组/末级"},
			Links:  map[string]sessionLink{child.ID: {Parent: parent.ID}},
		})
		prefix := ws.Target.key() + "|" + ws.Path + "|"
		built.organizationCollapsed.Set(map[string]bool{prefix + "组": true, prefix + "组/子组": true, prefix + "组/子组/末级": true})
		built.selectSession(child)
	})
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return railSessionInView(screen, "分页子会话")
	})
	if got := built.workspaceOf(project).Visible.GetUntracked(); got != projectSessionPage+3 {
		t.Errorf("visible roots = %d, want %d after revealing the paged child", got, projectSessionPage+3)
	}
	// The group remains a normal disclosure after navigation.
	screen.Press("id:session-group-heading >> nth=0")
	screen.WaitForGone("id:rail-content-scroll >> role:button /^分页子会话$/", 5*time.Second)
}

func TestSearchAndPaletteRevealRailSession(t *testing.T) {
	for _, route := range []string{"search-loaded", "search-new", "palette"} {
		t.Run(route, func(t *testing.T) {
			project := t.TempDir()
			built, screen := railFixture(t, project)
			waitProjects(t, screen, 1)
			screen.Post(func() {
				built.cfg.SessionSort = "name"
				ws := built.workspaceOf(project)
				var list []*session
				for i := 0; i < projectSessionPage+3; i++ {
					list = append(list, built.blankSession(fmt.Sprintf("search-%02d", i), ws, fmt.Sprintf("aa 会话 %02d", i)))
				}
				if route != "search-new" {
					list = append(list, built.blankSession("search-target", ws, "zz 搜索目标"))
				}
				ws.Sessions.Set(list)
				built.selectSession(list[0])
			})
			screen.WaitFor("id:tab", 5*time.Second)
			screen.Post(func() {
				built.filter.Set("不匹配目标的旧筛选")
				built.setProjectExpanded(built.workspaceOf(project), false)
				if route == "palette" {
					built.runCommand("session:search-target")
					return
				}
				hit := searchHit{ID: "search-target", Title: "zz 搜索目标", Cwd: project, InTitle: true}
				result := &searchResult{query: "搜索目标", hits: []searchHit{hit}}
				built.searchText.Set(result.query)
				built.searchResults.Set(result)
				built.chooseSearchHit(result, hit)
			})
			screen.WaitUntil(5*time.Second, func() bool {
				screen.Settle()
				return built.activeID.GetUntracked() == "search-target" && railSessionInView(screen, "zz 搜索目标")
			})
			if got := built.filter.GetUntracked(); got != "" {
				t.Errorf("rail filter = %q; expected the conflicting filter to clear", got)
			}
		})
	}
}
