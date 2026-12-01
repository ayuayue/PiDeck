//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"
)

func TestGitBranchMenuKeepsScrollOnRefresh(t *testing.T) {
	for _, trigger := range []string{"composer-git-branch", "git-branch"} {
		t.Run(trigger, func(t *testing.T) {
			dir, run := gitFixture(t)
			for i := 0; i < 30; i++ {
				run("branch", fmt.Sprintf("feature/%02d", i))
			}
			a, screen, _ := startComposerGitApp(t, dir)
			if trigger == "git-branch" {
				screen.Post(func() { a.drawer.Set(true) })
				screen.WaitFor("id:git-branch", 5*time.Second)
			}
			screen.Press("id:" + trigger)
			screen.WaitFor("role:option feature/29", 10*time.Second)
			// Opening refreshes branch metadata asynchronously. Finish that read
			// before checking subsequent periodic and explicit refreshes.
			waitForRead := func() {
				t.Helper()
				screen.WaitUntil(20*time.Second, func() bool {
					idle := false
					screen.Post(func() { idle = !a.git.working && !a.git.pending })
					screen.Settle()
					return idle
				})
			}
			waitForRead()
			screen.Scroll("id:git-branches-scroll", 300)
			before := screen.Find("id:git-branches-scroll").Offset.Y
			if before <= 0 {
				t.Fatalf("branch menu did not scroll: %v", before)
			}
			for _, refresh := range []struct {
				name string
				run  func()
			}{{"poll", a.git.poll}, {"full refresh", a.git.refreshAll}} {
				screen.Post(refresh.run)
				waitForRead()
				screen.Settle()
				if got := screen.Find("id:git-branches-scroll").Offset.Y; got != before {
					t.Fatalf("%s moved branch menu from %v to %v", refresh.name, before, got)
				}
			}
			// New branch data must still arrive without replacing the viewport.
			run("branch", "feature/new")
			screen.Post(a.git.refreshAll)
			waitForRead()
			screen.WaitFor("role:option feature/new", 5*time.Second)
			if got := screen.Find("id:git-branches-scroll").Offset.Y; got != before {
				t.Fatalf("new branch data moved branch menu from %v to %v", before, got)
			}
		})
	}
}
