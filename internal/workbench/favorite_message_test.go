//go:build !js && !android && !ios

package workbench

import (
	"reflect"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestChatMessageFavorites(t *testing.T) {
	a, screen, s := chatDesignFixture(t, 0)
	t.Cleanup(favoriteWrites.Wait)
	const prompt = "保留这条用户消息，稍后继续处理。"
	const answer = "## 收藏内容\n\n保留 **Markdown** 和 `code`。"
	screen.Post(func() {
		s.turns.Set([]turn{{ID: "favorite-message", Prompt: prompt, Final: answer, Status: chat.Completed}})
	})
	screen.Settle()
	for _, width := range []core.Points{1320, 760, 480} {
		screen.Resize(width, 860)
		screen.Settle()
		for _, id := range []string{"prompt-favorite", "turn-favorite"} {
			button := screen.Find("id:" + id).Bounds()
			transcript := screen.Find("id:transcript").Bounds()
			if button.Origin.X < transcript.Origin.X || button.Origin.X+button.Size.Width > transcript.Origin.X+transcript.Size.Width {
				t.Fatalf("%s escaped the transcript at width %.0f: button=%+v, transcript=%+v", id, width, button, transcript)
			}
		}
	}
	screen.Resize(1320, 860)
	screen.Settle()
	if nsgotest.Target() != "" {
		screen.Screenshot("message-favorites")
	}
	screen.Press("id:turn-favorite")
	screen.WaitFor("text:已收藏回复", 5*time.Second)
	screen.Press("id:prompt-favorite")
	screen.WaitFor("text:已收藏消息", 5*time.Second)
	entries := a.favoriteList()
	if len(entries) != 2 || entries[0].Text != prompt || entries[1].Text != answer {
		t.Fatalf("message snapshots = %+v", entries)
	}
	for _, e := range entries {
		if e.SessionID != s.ID || e.SessionTitle != s.title.GetUntracked() || e.Project != s.WS {
			t.Fatalf("favorite lost its source conversation: %+v", e)
		}
	}
	if saved := a.loadFavorites(); !reflect.DeepEqual(saved, entries) {
		t.Fatalf("durable favorites = %+v, want %+v", saved, entries)
	}
	screen.Press("id:turn-favorite")
	screen.Press("id:prompt-favorite")
	screen.WaitUntil(5*time.Second, func() bool { return a.favWriteTail == nil })
	if got := a.favoriteList(); !reflect.DeepEqual(got, entries) {
		t.Fatalf("repeated clicks changed saved snapshots: %+v", got)
	}
	screen.Post(func() { a.openFavorites() })
	screen.WaitFor("id:favorite-filter-reply", 5*time.Second)
	screen.Press("id:favorite-filter-reply")
	screen.Find("id:favorite-" + entries[0].ID)
	screen.Find("id:favorite-" + entries[1].ID)
	screen.Press("id:favorite-copy-" + entries[0].ID)
	if screen.Clipboard != prompt {
		t.Fatalf("copied user message = %q, want %q", screen.Clipboard, prompt)
	}
}

func TestFavoritePromptFailureKeepsSavedEntries(t *testing.T) {
	a, screen := startFavoriteFixture(t)
	before := a.favoriteList()
	restore := blockFavoriteWrites(t, a)
	s := &session{ID: "prompt-session", title: core.NewSignal(a.cx, "saved prompt conversation")}
	message := turn{Prompt: "This user message must survive a restart."}
	a.favoritePrompt(s, message)
	expectFavoriteSaveFailure(t, a, screen, before, "已收藏消息")
	restore()
	a.favoritePrompt(s, message)
	screen.WaitFor("text:已收藏消息", 5*time.Second)
	if saved := a.loadFavorites(); len(saved) != 3 || saved[0].Text != message.Prompt || saved[0].SessionID != s.ID {
		t.Fatalf("retry did not persist the user message: %+v", saved)
	}
}
