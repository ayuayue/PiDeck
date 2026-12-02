//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestLargeProcessKeepsMountedToolsBounded(t *testing.T) {
	for _, count := range []int{1200, 10000} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			a, screen, s := chatNavigationMotionFixture(t, 1, false, false)
			turns := historyScaleTurns(1, 1, count)
			turns[0].Steps[0].Text = ""
			onNativeUI(t, screen, a, func() { s.turns.Set(turns) })
			screen.Press("id:turn-fold")
			screen.Press("id:process-g:scale-0-step-0/p0")
			bounded := func() {
				t.Helper()
				got := len(screen.QueryMounted("id:process-body >> role:button"))
				if got < 1 || got > 100 {
					t.Fatalf("expanded %d-tool process mounts %d tool controls, want 1..100", count, got)
				}
				t.Logf("%d tools: %d mounted controls", count, got)
			}
			bounded()
			scrollProcessToEnd(t, screen)
			last := fmt.Sprintf("label:读取 source-0-%d.txt", count-1)
			screen.WaitFor(last, 5*time.Second)
			screen.ScrollIntoView(last)
			bounded()
			screen.Press(last)
			screen.FindMounted("id:tool-output")
			scrollProcessToEnd(t, screen)
			screen.ScrollIntoView("text:tool result line")
			output := screen.Find("text:tool result line").Bounds()
			viewport := screen.Find("id:process-body").Bounds()
			if output.Origin.Y < viewport.Origin.Y-1 || output.Origin.Y+output.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
				t.Fatalf("last tool output is clipped: output=%v viewport=%v", output, viewport)
			}
			if count == 1200 {
				shot(screen, "ui-audit/process-tools-large")
			}
			const header = "id:process-g:scale-0-step-0/p0"
			if nsgotest.Target() == "windows" {
				v := screen.Find("id:chat-transcript").Bounds()
				// A wheel at the transcript center is consumed by the nested
				// process list; use the outer thumb to reveal its header.
				screen.DragAt("id:chat-transcript", core.Point{X: v.Size.Width - 6, Y: v.Size.Height - 6}, core.Point{Y: 12 - v.Size.Height})
			} else {
				screen.ScrollTo("id:chat-transcript", core.Point{})
			}
			screen.ScrollIntoView(header)
			screen.Press(header)
			screen.WaitForGone("id:process-body", 5*time.Second)
			screen.Press("id:process-g:scale-0-step-0/p0")
			scrollProcessToEnd(t, screen)
			screen.WaitFor(last, 5*time.Second)
			screen.FindMounted("id:tool-output")
			bounded()
		})
	}
}

func scrollProcessToEnd(t *testing.T, screen *nsgotest.App) {
	t.Helper()
	v := screen.Find("id:process-body")
	if nsgotest.Target() == "windows" {
		bounds := v.Bounds()
		screen.DragAt("id:process-body", core.Point{X: bounds.Size.Width - 6, Y: 6}, core.Point{Y: bounds.Size.Height - 12})
		// The native thumb uses the content span from pointer-down. A single
		// remaining-distance wheel also covers newly measured row heights.
		v = screen.Find("id:process-body")
		if remaining := v.Content.Height - v.Bounds().Size.Height - v.Offset.Y; remaining > 1 {
			screen.Scroll("id:process-body", remaining)
		}
		return
	}
	screen.ScrollTo("id:process-body", core.Point{Y: max(0, v.Content.Height-v.Bounds().Size.Height)})
}
