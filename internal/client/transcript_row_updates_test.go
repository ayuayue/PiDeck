package client

import (
	"testing"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileTranscriptKeepsUnchangedRows(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *mobileApp
	messages := []remotewire.Message{
		{Turn: 1, Role: "user", Text: "Earlier question"},
		{Turn: 1, Role: "assistant", Text: "Earlier answer"},
		{Turn: 2, Role: "tool", Text: "Running command", Tool: &remotewire.ToolLine{Name: "bash", Status: "running"}},
		{Turn: 2, Role: "assistant", Text: "Streaming answer"},
	}
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.active.Set("s1")
		a.running.Set(true)
		a.messages.Set(messages)
		return a.transcriptList()
	}, nsgotest.Size(420, 860), nsgotest.Environment(core.Environment{ReduceMotion: true}))
	question := app.Find("text:Earlier question").ID
	answer := app.Find("text:Earlier answer").ID
	tool := app.Find("id:mobile-tool-row").ID
	app.Post(func() {
		next := append([]remotewire.Message(nil), messages...)
		next[3].Text = "Streaming answer grows"
		a.messages.Set(next)
	})
	app.Settle()
	app.Find("text:Streaming answer grows")
	if app.Find("text:Earlier question").ID != question || app.Find("text:Earlier answer").ID != answer || app.Find("id:mobile-tool-row").ID != tool {
		t.Fatal("streaming text rebuilt an unchanged row")
	}
	app.Post(func() {
		next := append([]remotewire.Message(nil), a.messages.GetUntracked()...)
		next[2].Tool = &remotewire.ToolLine{Name: "bash", Status: "done", Output: "Finished output"}
		a.messages.Set(next)
	})
	app.Settle()
	if app.Find("text:Earlier answer").ID != answer || app.Find("id:mobile-tool-row").ID == tool {
		t.Fatal("tool update did not rebuild just the changed row")
	}
	app.Post(func() { a.running.Set(false) })
	app.Settle()
	app.Find("id:mobile-process")
	// The virtual list may retain hidden cells in its reuse pool.
	if working := len(app.Query("id:mobile-working")); working != 0 {
		t.Fatalf("finishing a turn retained %d visible working rows", working)
	}
	if got := app.Find("text:Earlier answer").ID; got != answer {
		t.Fatalf("finishing a turn rebuilt earlier answer: id=%d, want %d", got, answer)
	}
	app.Post(func() {
		a.messages.Set(append([]remotewire.Message{{Turn: 0, Role: "user", Text: "Prepended history"}}, a.messages.GetUntracked()...))
	})
	app.Settle()
	app.Find("text:Prepended history")
	if app.Find("text:Earlier answer").ID != answer {
		t.Fatal("prepending history rebuilt an existing row")
	}
	app.Post(func() { a.findSelected.Set(transcriptRowKey{Turn: 1, Ordinal: 1}) })
	app.Settle()
	app.Find("id:mobile-find-selected")
	if app.Find("text:Earlier answer").ID != answer {
		t.Fatal("selecting another row rebuilt an unselected row")
	}
}
