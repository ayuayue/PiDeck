//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestDiagSessionDetailsDescribeOutcomeWithoutConversation(t *testing.T) {
	var a *app
	var s *session
	const private = "private-conversation-body"
	root := func(cx *core.Scope) core.Node {
		a = &app{cx: cx}
		start := cx.Now().Add(-12500 * time.Millisecond)
		s = &session{ID: "private-session-id", backend: "acp",
			model: core.NewSignal(cx, modelInfo{Provider: "provider", ID: "model"}),
			turns: core.NewSignalFunc(cx, []turn{{Start: start, End: start.Add(12 * time.Second), Status: chat.Failed,
				Model: "actual-model", Tools: 3, Usage: usageInfo{Input: 1200, Output: 340, CacheRead: 800},
				Prompt: private, Final: private, Err: private}}, nil)}
		return core.View{}
	}
	screen := nsgotest.Start(t, root)
	a.recordAppEvent(eventSessionOpened, appEvent{Session: s})
	a.recordAppEvent(eventTurnDone, appEvent{Session: s, Data: map[string]string{"prompt": private, "status": private}})
	events := a.diagSnapshot()
	if len(events) != 2 {
		t.Fatalf("event count = %d", len(events))
	}
	for _, want := range []string{"ACP", "provider/model", apptext.T("历史回合：%d", 1)} {
		if !strings.Contains(events[0].Text, want) {
			t.Errorf("open event omitted %q: %s", want, events[0].Text)
		}
	}
	for _, want := range []string{"actual-model", "12s", "1200", "340", "800", apptext.T("失败")} {
		if !strings.Contains(events[1].Text, want) {
			t.Errorf("turn event omitted %q: %s", want, events[1].Text)
		}
	}
	if events[1].Level != "error" {
		t.Errorf("failed turn severity = %s", events[1].Level)
	}
	for _, ev := range events {
		if strings.Contains(ev.Text, private) || ev.Session == s.ID {
			t.Fatalf("conversation content escaped into diagnostic details: %+v", ev)
		}
		if !(diagFilter{Text: "model"}).matches(ev) {
			t.Fatal("details must be searchable through the existing text filter")
		}
	}
	_ = screen
}
