//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"math"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestTenThousandTurnHistoryStaysWindowed(t *testing.T) {
	for _, scale := range []float32{1, 2} {
		t.Run(fmt.Sprintf("%gx", scale), func(t *testing.T) {
			const count = 10000
			// Node/append budgets compare settled positions. Native smooth
			// scrolling is not part of the SDK test surface's animation wait.
			a, screen, s := chatNavigationMotionFixture(t, count, true, false,
				nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale}))
			onNativeUI(t, screen, a, func() { s.window.Set(count) })
			bounded := func() {
				t.Helper()
				n := len(screen.QueryMounted("id:chat-reply"))
				if n < 1 || n > 24 {
					t.Fatalf("10000-turn history mounts %d replies, want 1..24", n)
				}
				t.Logf("10000 turns at %gx: %d mounted replies", scale, n)
			}
			for _, index := range []int{0, count / 2, count - 1, count / 2} {
				onNativeUI(t, screen, a, func() { a.jumpToTurnIndex(s, index) })
				screen.WaitFor(fmt.Sprintf("id:transcript-turn-motion-turn-%d", index), 5*time.Second)
				bounded()
			}
			anchor := fmt.Sprintf("id:transcript-turn-motion-turn-%d", count/2)
			beforeY := screen.Find(anchor).Bounds().Origin.Y
			var before core.ListPosition
			var hadPosition bool
			onNativeUI(t, screen, a, func() { before, hadPosition = s.transcript.ListPosition() })
			if !hadPosition {
				t.Fatal("expanded history has no committed reading anchor")
			}
			onNativeUI(t, screen, a, func() {
				s.turns.Update(func(current []turn) []turn {
					return append(append([]turn(nil), current...), turn{ID: "budget-tail", Prompt: "Appended history", Final: "A final reply.", Status: chat.Completed})
				})
				s.window.Set(count + 1)
			})
			var after core.ListPosition
			onNativeUI(t, screen, a, func() { after, hadPosition = s.transcript.ListPosition() })
			if !hadPosition {
				t.Fatal("appending history discarded the committed reading anchor")
			}
			afterY := screen.Find(anchor).Bounds().Origin.Y
			if math.Abs(float64(beforeY-afterY)) > 1 || s.conversation.following.GetUntracked() {
				t.Fatalf("appending history moved the reader: y=%v→%v before=%+v after=%+v", beforeY, afterY, before, after)
			}
			bounded()
			onNativeUI(t, screen, a, func() { s.conversation.JumpToLatest() })
			screen.WaitFor("id:transcript-turn-budget-tail", 5*time.Second)
			bounded()
		})
	}
}
