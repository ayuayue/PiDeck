//go:build !js && !android && !ios

package workbench

// Checks reusing a recent commit message from the commit box.

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestGitRecentMessageFitsDrawer(t *testing.T) {
	for _, width := range []core.Points{260, 320, 420} {
		t.Run(fmt.Sprint(width), func(t *testing.T) {
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			subject := "feat(client): " + strings.Repeat("手机端分批加载历史与文件并保护当前会话", 8)
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a := &app{cx: cx, git: newGitRepo(cx), aiBusy: core.NewSignal(cx, "")}
				a.git.state.Set(gitState{Checked: true, IsRepo: true, Commits: []gitCommit{{Subject: subject}}})
				return core.View{TestID: "git-commit-pane", Style: core.Style{Padding: core.All(viewkit.PanelInset), MinWidth: core.Pt(0)},
					Children: []core.Node{a.gitCommitBox(cx)}}
			}, nsgotest.Size(width, 560))
			pane := screen.Find("id:git-commit-pane").Bounds()
			left, right := pane.Origin.X+viewkit.PanelInset, pane.Origin.X+pane.Size.Width-viewkit.PanelInset
			var check func(*nsgotest.View)
			check = func(v *nsgotest.View) {
				t.Helper()
				b := v.Bounds()
				if b.Origin.X < left-0.5 || b.Origin.X+b.Size.Width > right+0.5 {
					t.Errorf("recent message child extends beyond the drawer: text=%q bounds=%v, allowed %.1f..%.1f", v.Text, b, left, right)
				}
				for _, child := range v.Children {
					check(child)
				}
			}
			check(screen.Find("id:git-msg-recent"))
			shot(screen, fmt.Sprintf("git-recent-message-%d", int(width)))
			screen.Press("id:git-msg-recent")
			left, right = pane.Origin.X+8, pane.Origin.X+pane.Size.Width-8
			check(screen.Find("id:git-msg-recent-item"))
			screen.Press("id:git-msg-recent-item")
			if got := screen.Find("id:git-commit-message").Text; got != subject {
				t.Fatalf("selected message = %q, want the complete subject", got)
			}
		})
	}
}

func TestGitRecentMessage(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	dir, _ := gitFixture(t)
	app := startGitApp(t, dir)
	// One line names the newest subject, and the dropdown holds it and the
	// ones before it.
	app.WaitFor("id:git-msg-recent", 20*time.Second)
	app.Press("id:git-msg-recent")
	app.WaitFor("id:git-msg-recent-item >> nth=1", 5*time.Second)
	app.Press("id:git-msg-recent-item >> nth=0")
	app.WaitUntil(5*time.Second, func() bool { return strings.TrimSpace(app.Find("id:git-commit-message").Text) != "" })
	if got := strings.TrimSpace(app.Find("id:git-commit-message").Text); got != "second" {
		t.Fatalf("message = %q, want the newest subject", got)
	}
}
