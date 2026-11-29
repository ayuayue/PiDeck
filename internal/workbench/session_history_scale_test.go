//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func historyScaleTurns(count, steps, calls int) []turn {
	turns := make([]turn, count)
	for i := range turns {
		id := fmt.Sprintf("scale-%d", i)
		tt := turn{ID: id, Prompt: fmt.Sprintf("Scale prompt %d", i), Final: fmt.Sprintf("Scale final %d.", i), Status: chat.Completed, Tools: steps * calls}
		for j := range steps {
			st := turnStep{ID: fmt.Sprintf("%s-step-%d", id, j), Text: fmt.Sprintf("Scale prose %d/%d.\n\nChecking the next operation.", i, j), Thinking: "Check the inputs first."}
			for k := range calls {
				st.Tools = append(st.Tools, toolRun{CallID: fmt.Sprintf("%s-tool-%d", st.ID, k), Name: "read", Action: "读取", Detail: fmt.Sprintf("source-%d-%d.txt", j, k), Output: strings.Repeat("tool result line\n", 8), Status: chat.Completed})
			}
			tt.Steps = append(tt.Steps, st)
		}
		turns[i] = tt
	}
	return turns
}

func TestThousandTurnToolHistoryStaysWindowed(t *testing.T) {
	a, screen, existing := startNativeSurfaceApp(t)
	turns := historyScaleTurns(1000, 10, 10)
	var history *session
	onNativeUI(t, screen, a, func() {
		ws := a.workspaceFor(existing.Target, existing.WS)
		history = a.blankSession("scale-history", ws, "Scale history")
		history.turns.Set(turns)
		// The reader previously expanded the full history. Reopening must
		// mount nearby turns, even with 100,000 tools in the transcript.
		history.window.Set(len(turns))
		ws.Sessions.Set([]*session{history, existing})
	})
	started := time.Now()
	screen.Press("id:session-row >> nth=0")
	screen.WaitFor("text:Scale final 999.", 5*time.Second)
	t.Logf("opened 1000 turns / 100000 tool calls in %s", time.Since(started))
	bounded := func() {
		t.Helper()
		if mounted := len(screen.QueryMounted("id:chat-reply")); mounted == 0 || mounted > 24 {
			t.Fatalf("mounted %d replies, want between 1 and 24", mounted)
		}
	}
	bounded()
	screen.Press("id:axis-tick-0")
	screen.WaitFor("text:Scale prompt 0", 5*time.Second)
	bounded()
	onNativeUI(t, screen, a, func() { a.jumpToTurnIndex(history, 499) })
	screen.WaitFor("text:Scale prompt 499", 5*time.Second)
	bounded()
	screen.Press("id:session-row >> nth=1")
	screen.Press("id:session-row >> nth=0")
	screen.WaitFor("text:Scale prompt 499", 5*time.Second)
	bounded()
	onNativeUI(t, screen, a, func() { a.jumpToTurnIndex(history, 999) })
	screen.WaitFor("text:Scale prompt 999", 5*time.Second)
	screen.Press("id:transcript-turn-scale-999 >> id:turn-fold")
	screen.Press("id:process-g:scale-999-step-0/p0")
	screen.FindMounted("id:transcript-turn-scale-999 >> id:process-body")
	onNativeUI(t, screen, a, func() { a.jumpToTurnIndex(history, 0) })
	screen.WaitFor("text:Scale prompt 0", 5*time.Second)
	onNativeUI(t, screen, a, func() { a.jumpToTurnIndex(history, 999) })
	screen.WaitFor("text:Scale prompt 999", 5*time.Second)
	screen.FindMounted("id:transcript-turn-scale-999 >> id:process-body")
	bounded()
	onNativeUI(t, screen, a, func() {
		history.conversation.JumpToLatest()
		history.turns.Update(func(current []turn) []turn {
			updated := append([]turn(nil), current...)
			return append(updated, turn{ID: "scale-live", Prompt: "New live prompt", Status: chat.Running})
		})
	})
	screen.WaitFor("text:New live prompt", 5*time.Second)
	onNativeUI(t, screen, a, func() { history.streamText.Set("A live answer after the long history.") })
	screen.WaitFor("text:A live answer after the long history.", 5*time.Second)
	bounded()
	var agent bool
	var total int
	onNativeUI(t, screen, a, func() { agent, total = history.hasAgent(), len(history.turns.GetUntracked()) })
	if agent || total != 1001 {
		t.Fatalf("history changed while browsing: agent=%t turns=%d", agent, total)
	}
}

func TestThousandTurnFindVisitsWholeHistory(t *testing.T) {
	a, screen, s := startNativeSurfaceApp(t)
	turns := historyScaleTurns(1000, 10, 10)
	onNativeUI(t, screen, a, func() {
		s.turns.Set(turns) // The normal 24-turn opening window remains in use.
		a.openChatFind()
		a.setChatFind("Scale final")
	})
	screen.WaitFor("text:1000 条匹配", 5*time.Second)
	screen.WaitFor("text:Scale final 0.", 5*time.Second)
	if got := len(screen.QueryMounted("id:chat-reply")); got != 1 {
		t.Fatalf("find mounted %d replies, want one matching turn", got)
	}
	screen.Press("id:chat-find-next")
	screen.WaitFor("text:Scale final 1.", 5*time.Second)
	screen.Press("id:chat-find-prev")
	screen.WaitFor("text:Scale final 0.", 5*time.Second)
	screen.Press("id:chat-find-prev")
	screen.WaitFor("text:Scale final 999.", 5*time.Second)
	screen.Press("id:chat-find-next")
	screen.WaitFor("text:Scale final 0.", 5*time.Second)
	for _, index := range []int{250, 500, 750, 999} {
		onNativeUI(t, screen, a, func() { a.jumpToTurnIndex(s, index) })
		screen.WaitFor(fmt.Sprintf("text:Scale final %d.", index), 5*time.Second)
	}
	onNativeUI(t, screen, a, func() { a.setChatFind("no matching history text") })
	screen.WaitFor("text:0 条匹配", 5*time.Second)
	if got := len(screen.Query("id:chat-reply")); got != 0 {
		t.Fatalf("unmatched query still shows %d replies", got)
	}
	// A match in a folded tool result is still navigable when it has no
	// mounted prose highlight. All 1000 turns contain the same tool text.
	onNativeUI(t, screen, a, func() { a.setChatFind("tool result line") })
	screen.WaitFor("text:1000 条匹配", 5*time.Second)
	screen.Press("id:chat-find-next")
	screen.FindMounted("text:Scale prompt 1")
	// Choosing an unfiltered turn from the ruler leaves a query which
	// would otherwise hide that turn, then lands on the chosen message.
	onNativeUI(t, screen, a, func() { a.setChatFind("Scale final 0."); a.jumpToTurnIndex(s, 500) })
	screen.WaitForGone("id:chat-find", 5*time.Second)
	screen.WaitFor("text:Scale prompt 500", 5*time.Second)
}

func TestChatFindStepsBetweenOccurrencesAndTurns(t *testing.T) {
	a, screen, s := startNativeSurfaceApp(t)
	onNativeUI(t, screen, a, func() {
		s.turns.Set([]turn{
			{ID: "find-first", Prompt: "First search turn", Final: "Needle then needle.", Status: chat.Completed},
			{ID: "find-last", Prompt: "Last search turn", Final: "Needle again, needle last.", Status: chat.Completed},
		})
		a.openChatFind()
		a.setChatFind("needle")
	})
	selected := func(turnID string, occurrence int) {
		t.Helper()
		screen.Find("id:transcript-turn-" + turnID)
		var count, at int
		onNativeUI(t, screen, a, func() { count, at = a.chatSearch.Count(), a.chatSearch.Selected() })
		if count != 2 || at != occurrence {
			t.Fatalf("find selection = %d/%d, want %d/2 in %s", at, count, occurrence, turnID)
		}
	}
	selected("find-first", 1)
	screen.Press("id:chat-find-next")
	selected("find-first", 2)
	screen.Press("id:chat-find-next")
	selected("find-last", 1)
	screen.Press("id:chat-find-prev")
	selected("find-first", 2)
	screen.Press("id:chat-find-prev")
	selected("find-first", 1)
	screen.Press("id:chat-find-prev")
	selected("find-last", 2)
	// Replacing the selected turn's text must not leave old highlight
	// registrations behind after a streamed or reloaded result changes.
	onNativeUI(t, screen, a, func() {
		s.turns.Update(func(current []turn) []turn {
			updated := append([]turn(nil), current...)
			updated[1].Final = "The previous search word is gone."
			return updated
		})
	})
	screen.WaitFor("text:1 条匹配", 5*time.Second)
	selected("find-first", 1)
}

func TestHistoryToolGroupWith1200CallsExpands(t *testing.T) {
	a, screen, s := startNativeSurfaceApp(t)
	turns := historyScaleTurns(1, 1, 1200)
	turns[0].Steps[0].Text = ""
	onNativeUI(t, screen, a, func() { s.turns.Set(turns) })
	screen.Press("id:turn-fold")
	screen.Press("id:process-g:scale-0-step-0/p0")
	screen.FindMounted("label:读取 source-0-1199.txt")
	// Reveal the end of the bounded process scroll, including the last
	// tool's output, without expanding an unrelated call.
	screen.ScrollTo("id:process-body", core.Point{Y: 1e6})
	screen.Press("label:读取 source-0-1199.txt")
	screen.FindMounted("id:tool-output")
	screen.FindMounted("text:tool result line")
}
