//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestGitBranchCreateFromBothMenus(t *testing.T) {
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
			button := screen.Find("role:button 新建分支").Bounds()
			viewport := screen.Find("id:git-branches-scroll").Bounds()
			if button.Origin.Y+button.Size.Height > viewport.Origin.Y+1 {
				t.Fatalf("new branch action %+v is not pinned above branch list %+v", button, viewport)
			}
			screen.Scroll("id:git-branches-scroll", 300)
			if got := screen.Find("role:button 新建分支").Bounds(); got != button {
				t.Fatalf("scroll moved new branch action from %+v to %+v", button, got)
			}
			if nsgotest.Target() != "" {
				shot(screen, "git-create-"+trigger)
			}
			screen.Press("role:button 新建分支")
			screen.WaitFor("id:git-new-branch", 5*time.Second)
			screen.WaitForGone("id:git-branches-scroll", 5*time.Second)
			// Cancelling leaves the repository untouched.
			screen.Press("role:button 取消")
			if got := strings.TrimSpace(run("branch", "--show-current")); got != "main" {
				t.Fatalf("cancel changed branch to %q", got)
			}
			screen.Press("id:" + trigger)
			screen.Press("role:button 新建分支")
			screen.WaitFor("id:git-new-branch", 5*time.Second)
			screen.Type("label:分支名", "feature/from-picker")
			screen.Press("role:button 创建并切换")
			screen.WaitForGone("id:git-new-branch", 5*time.Second)
			screen.WaitUntil(15*time.Second, func() bool {
				return strings.Contains(screen.Find("id:composer-git-branch").Props.Label, "feature/from-picker")
			})
			if got := strings.TrimSpace(run("branch", "--show-current")); got != "feature/from-picker" {
				t.Fatalf("created branch = %q, want feature/from-picker", got)
			}
		})
	}
}
