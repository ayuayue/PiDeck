//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestToolDiffKeepsMountedLinesBounded(t *testing.T) {
	for _, count := range []int{1000, 20000} {
		for _, scale := range []float32{1, 2} {
			for _, width := range []core.Points{420, 720} {
				t.Run(fmt.Sprintf("%d/%gx/%g", count, scale, width), func(t *testing.T) {
					lines := make([]string, count)
					for i := range lines {
						lines[i] = fmt.Sprintf("%c diff-line-%05d", "+-@"[i%3], i)
						if i%19 == 0 || i == count-1 {
							lines[i] += " " + strings.Repeat("wrapped ", 10)
						}
					}
					var a *app
					var current *core.Signal[toolRun]
					screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
						cx.SetTheme(viewkit.Theme())
						a = &app{cx: cx, chatFont: core.NewSignal(cx, 16.0), clock: core.NewSignal(cx, time.Unix(1700000000, 0))}
						s := &session{ID: "diff", uiSeq: core.NewSignal(cx, 0), openTools: map[string]bool{"diff/tool/edit-1": true}}
						current = core.NewSignalFunc(cx, toolRun{CallID: "edit-1", Name: "edit", Action: "编辑", Detail: "patch.txt", Diff: strings.Join(lines, "\n"), Status: chat.Completed}, nil)
						return core.Scroll{Style: ui.FillRest, Children: []core.Node{a.toolRow(s, current.Get)}}
					}, nsgotest.Size(width, 400), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, ReduceMotion: true}))
					checkBudget := func() {
						t.Helper()
						mounted := len(screen.QueryMounted("id:tool-output >> text:diff-line-"))
						if mounted == 0 || mounted > 100 {
							t.Fatalf("%d-line diff mounts %d text rows, want 1..100", count, mounted)
						}
						t.Logf("diff lines=%d, mounted text rows=%d", count, mounted)
					}
					checkBudget()
					added := screen.Find("text:diff-line-00000")
					removed := screen.Find("text:diff-line-00001")
					context := screen.Find("text:diff-line-00002")
					if added.TextStyle.Color == removed.TextStyle.Color || removed.TextStyle.Color == context.TextStyle.Color {
						t.Fatal("diff line kinds lost their distinct colors")
					}
					scrollEnd := func() {
						t.Helper()
						viewport := screen.Find("id:tool-output").Bounds()
						if nsgotest.Target() == "windows" {
							screen.DragAt("id:tool-output", core.Point{X: viewport.Size.Width - 6, Y: 6}, core.Point{Y: viewport.Size.Height - 12})
							// Native dragging keeps its initial span while wrapped rows measure.
							scroll := screen.Find("id:tool-output")
							if remaining := scroll.Content.Height - viewport.Size.Height - scroll.Offset.Y; remaining > 1 {
								screen.Scroll("id:tool-output", remaining)
							}
						} else {
							scroll := screen.Find("id:tool-output")
							screen.ScrollTo("id:tool-output", core.Point{Y: max(0, scroll.Content.Height-viewport.Size.Height)})
							screen.Settle()
						}
					}
					scrollEnd()
					screen.ScrollIntoView("text:" + lines[len(lines)-1])
					checkBudget()
					viewport := screen.Find("id:tool-output").Bounds()
					last := screen.Find("text:" + lines[len(lines)-1]).Bounds()
					if last.Origin.Y < viewport.Origin.Y-1 || last.Origin.Y+last.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || last.Origin.X+last.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
						t.Fatalf("last diff line is clipped by the viewport: line=%v viewport=%v", last, viewport)
					}
					onNativeUI(t, screen, a, func() {
						run := current.GetUntracked()
						run.Diff += "\n+ diff-line-streamed-tail"
						current.Set(run)
					})
					checkBudget()
					screen.WaitFor("text:diff-line-streamed-tail", 5*time.Second)
					tail := screen.Find("text:diff-line-streamed-tail").Bounds()
					if tail.Origin.Y < viewport.Origin.Y-1 || tail.Origin.Y+tail.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
						t.Fatalf("appended diff did not follow the reached end: tail=%v viewport=%v", tail, viewport)
					}
					if count == 20000 && scale == 2 && width == 420 {
						shot(screen, "ui-audit/tool-diff-large")
					}
					screen.Scroll("id:tool-output", -160)
					var anchored *nsgotest.View
					for _, line := range screen.QueryMounted("id:tool-output >> text:diff-line-") {
						box := line.Bounds()
						if box.Origin.Y >= viewport.Origin.Y && box.Origin.Y+box.Size.Height <= viewport.Origin.Y+viewport.Size.Height && (anchored == nil || box.Origin.Y < anchored.Bounds().Origin.Y) {
							anchored = line
						}
					}
					if anchored == nil {
						t.Fatal("scrolled diff has no readable source line")
					}
					anchorText, anchorY := anchored.Text, anchored.Bounds().Origin.Y
					onNativeUI(t, screen, a, func() {
						run := current.GetUntracked()
						run.Diff += "\n+ diff-line-later-output"
						current.Set(run)
					})
					if delta := screen.Find("text:"+anchorText).Bounds().Origin.Y - anchorY; delta < -1 || delta > 1 {
						t.Fatalf("appended diff moved a reader who left the end by %g points", delta)
					}
					screen.PressAt("label:编辑 patch.txt", core.Point{X: 12, Y: 12})
					if len(screen.QueryMounted("text:diff-line-")) != 0 {
						t.Fatal("closed diff keeps its text rows mounted")
					}
					screen.PressAt("label:编辑 patch.txt", core.Point{X: 12, Y: 12})
					checkBudget()
				})
			}
		}
	}
}
