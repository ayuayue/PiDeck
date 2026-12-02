//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestGitExpandedChangesKeepMountedRowsBounded(t *testing.T) {
	for _, count := range []int{1000, 10000} {
		for _, mode := range []string{gitViewFlat, gitViewTree, "mixed"} {
			t.Run(fmt.Sprintf("%d/%s", count, mode), func(t *testing.T) {
				state := gitState{Checked: true, IsRepo: true, Branch: "main"}
				for i := range count {
					file := gitFile{Path: fmt.Sprintf("src/workbench/file-%05d.go", i), X: ' ', Y: 'M'}
					if mode == gitViewTree {
						file.Path = fmt.Sprintf("src/dir-%03d/file-%05d.go", i/100, i)
					}
					if mode == "mixed" && i%2 == 1 {
						file.X, file.Y = 'M', ' '
					}
					state.Files = append(state.Files, file)
				}
				var a *app
				screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
					cx.SetTheme(viewkit.Theme())
					a = &app{cx: cx, langRev: core.NewSignal(cx, 0), git: newGitRepo(cx)}
					a.git.state.Set(state)
					if mode == gitViewTree {
						a.git.view.Set(mode)
					}
					return core.Scroll{TestID: "git-scroll", Style: ui.FillRest, Children: []core.Node{
						core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset, Bottom: 16}}, Children: []core.Node{a.gitChanges(cx)}},
					}}
				}, nsgotest.Size(420, 400), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, ReduceMotion: true}))
				screen.ScrollIntoView("id:git-files-more")
				screen.Press("id:git-files-more")
				checkBudget := func() {
					t.Helper()
					mounted := len(screen.QueryMounted("id:git-file")) + len(screen.QueryMounted("id:git-staged-file"))
					if mounted == 0 || mounted > 100 {
						t.Fatalf("expanded %d-file repository mounts %d file rows, want 1..100", count, mounted)
					}
					t.Logf("repository files=%d, mounted file rows=%d", count, mounted)
				}
				checkBudget()
				viewport := screen.Find("id:git-scroll").Bounds()
				if nsgotest.Target() == "windows" {
					screen.DragAt("id:git-scroll", core.Point{X: viewport.Size.Width - 6, Y: 6}, core.Point{Y: viewport.Size.Height - 12})
				} else {
					scroll := screen.Find("id:git-scroll")
					screen.ScrollTo("id:git-scroll", core.Point{Y: max(0, scroll.Content.Height-viewport.Size.Height)})
					screen.Settle()
				}
				checkBudget()
				last := state.Files[count-1].Path
				row := screen.Find("label:" + last).Bounds()
				if row.Origin.Y < viewport.Origin.Y-1 || row.Origin.Y+row.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || row.Origin.X+row.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
					t.Fatalf("last changed file is not readable inside the viewport: row=%v viewport=%v", row, viewport)
				}
				if count == 10000 && mode == gitViewTree {
					shot(screen, "ui-audit/git-expanded-changes")
				}
				screen.WaitFor("id:git-files-fold", 5*time.Second)
				screen.Press("id:git-files-fold")
				if a.git.filesShown.GetUntracked() != gitFilesShown {
					t.Fatal("expanded changes did not collapse to the original page budget")
				}
				checkBudget()
			})
		}
	}
}
