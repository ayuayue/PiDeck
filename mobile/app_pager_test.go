package main

import (
	"fmt"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"

	"pideck/mobile/internal/app"
)

func TestTailRefreshDoesNotRewindOlderCursor(t *testing.T) {
	var a *mobileApp
	testApp := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = &mobileApp{chat: core.NewSignalFunc(cx, chatData{}, nil)}
		return ui.Text("pager", 14, ui.Regular, ui.ColorsOf(cx).Text)
	})
	page := func(ids []string, next *int) app.MessagePage {
		msgs := make([]app.Message, len(ids))
		for i, id := range ids {
			msgs[i] = app.Message{ID: id, Role: "user", Text: id}
		}
		return app.MessagePage{Messages: msgs, Total: 100, NextBefore: next}
	}
	ids := func(start int) []string {
		out := make([]string, 40)
		for i := range out {
			out[i] = fmt.Sprintf("m%d", start+i)
		}
		return out
	}
	forty := 40
	testApp.Post(func() { a.applyPage("s1", page(ids(40), &forty), false) })
	testApp.Settle()
	testApp.Post(func() { a.applyPage("s1", page(ids(0), nil), true) })
	testApp.Settle()
	var state chatData
	testApp.Post(func() { state = a.chat.Get() })
	testApp.Settle()
	if len(state.Messages) != 80 || !state.AllLoaded || state.HasOlder {
		t.Fatalf("after older page: rows=%d allLoaded=%v hasOlder=%v", len(state.Messages), state.AllLoaded, state.HasOlder)
	}
	testApp.Post(func() { a.applyPage("s1", page(ids(40), &forty), false) })
	testApp.Settle()
	testApp.Post(func() { state = a.chat.Get() })
	testApp.Settle()
	if len(state.Messages) != 80 || !state.AllLoaded || state.HasOlder {
		t.Fatalf("tail refresh rewound cursor: rows=%d allLoaded=%v hasOlder=%v", len(state.Messages), state.AllLoaded, state.HasOlder)
	}
}
