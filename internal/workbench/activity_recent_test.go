//go:build !js && !android && !ios

package workbench

// Checks stacked activity and recent sections, with the twenty newest
// unarchived sessions shown ten to a page at narrow sidebar widths.

import (
	"fmt"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
)

func TestActivityRecentView(t *testing.T) {
	project := t.TempDir()
	built, screen := railFixture(t, project)
	waitProjects(t, screen, 1)
	base := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	screen.Post(func() {
		ws := built.workspaceOf(project)
		var list []*session
		for i := range 25 {
			s := built.blankSession(fmt.Sprintf("s%02d", i), ws, fmt.Sprintf("会话 %02d", i))
			s.updated.Set(base.Add(time.Duration(i) * time.Minute))
			list = append(list, s)
		}
		list[23].runningSig.Set(true)
		ws.Sessions.Set(list)
		// The newest one is archived: it must not take a place.
		built.cfg.Archived = append(built.cfg.Archived, "s24")
	})
	screen.Settle()

	var got []string
	screen.Post(func() {
		for _, s := range built.recentSessions("") {
			got = append(got, s.ID)
		}
	})
	screen.Settle()
	if len(got) != recentLimit || got[0] != "s23" || got[len(got)-1] != "s04" {
		t.Fatalf("recent = %v, want the %d newest unarchived, s23 first and s04 last", got, recentLimit)
	}

	screen.Post(func() { built.openRailTab(railTabActivity) })
	screen.WaitFor("id:activity-running-s23", 5*time.Second)
	screen.WaitFor("id:recent-list", 5*time.Second)
	for _, width := range []core.Points{240, 292} {
		screen.Post(func() { built.railWidth.Set(width) })
		screen.Settle()
		live := screen.Find("id:activity-view-live").Bounds()
		recent := screen.Find("id:activity-view-recent").Bounds()
		liveList := screen.Find("id:activity-list").Bounds()
		if live.Size.Width <= 0 || live.Origin.X != recent.Origin.X || live.Size.Width != recent.Size.Width {
			t.Fatalf("sidebar width %v: sections must share the full width: live=%v, recent=%v", width, live, recent)
		}
		if recent.Origin.Y < liveList.Origin.Y+liveList.Size.Height {
			t.Fatalf("sidebar width %v: recent heading %v must follow activity list %v", width, recent, liveList)
		}
	}
	if len(screen.Query("id:recent-s23")) != 1 || len(screen.Query("id:recent-s14")) != 1 || len(screen.Query("id:recent-s13")) != 0 {
		t.Fatal("the first page must show the ten newest, s23 to s14")
	}
	if len(screen.Query("id:recent-pages")) != 1 {
		t.Fatal("twenty sessions must page in two")
	}
	screen.Post(func() { built.recentPage.Set(2) })
	screen.WaitFor("id:recent-s13", 5*time.Second)
	if len(screen.Query("id:recent-s04")) != 1 || len(screen.Query("id:recent-s23")) != 0 || len(screen.Query("id:recent-s03")) != 0 {
		t.Fatal("the second page must show s13 to s04 and nothing older")
	}

	screen.WaitFor("id:activity-running-s23", 5*time.Second)
	screen.Post(func() { built.workspaceOf(project).Sessions.GetUntracked()[23].runningSig.Set(false) })
	screen.WaitFor("text:目前没有需要处理的对话", 5*time.Second)
	screen.WaitFor("id:recent-s13", 5*time.Second)
	if built.recentPage.GetUntracked() != 2 {
		t.Fatal("activity updates must keep the recent section and its selected page")
	}
}
