//go:build !js && !android && !ios

package workbench

// Checks the activity column's recent view: the newest sessions by when
// they changed, at most twenty, ten to a page, and the view kept.

import (
	"fmt"
	"os"
	"testing"
	"time"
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
	screen.WaitFor("id:activity-view-recent", 5*time.Second)
	screen.Press("id:activity-view-recent")
	screen.WaitFor("id:recent-list", 5*time.Second)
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

	reopened, err := newStore(os.Getenv("PIDECK_V2_HOME"))
	if err != nil {
		t.Fatal(err)
	}
	if view := reopened.config().ActivityView; view != activityViewRecent {
		t.Fatalf("saved activity view = %q, want %q", view, activityViewRecent)
	}
	screen.Press("id:activity-view-live")
	screen.WaitFor("id:activity-view-live", 5*time.Second)
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:recent-list")) == 0 })
}
