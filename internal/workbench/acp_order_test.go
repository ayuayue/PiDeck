//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"testing"

	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestACPUpdatesPreserveTextAndToolOrder(t *testing.T) {
	app, screen, sess := startNativeSurfaceApp(t)
	onNativeUI(t, screen, app, func() {
		sess.acpTurnID = "acp-order"
		sess.turns.Set([]turn{{ID: sess.acpTurnID, Status: chat.Running}})

		app.applyACPUpdate(sess, acpUpdate{Kind: "tool_call", ToolID: "first", ToolName: "read", Title: "first.txt"})
		app.applyACPUpdate(sess, acpUpdate{Kind: "tool_call_update", ToolID: "first", Status: "completed"})
		app.applyACPUpdate(sess, acpUpdate{Kind: "agent_message_chunk", Text: "between tools"})
		app.applyACPUpdate(sess, acpUpdate{Kind: "tool_call", ToolID: "second", ToolName: "read", Title: "second.txt"})
		app.applyACPUpdate(sess, acpUpdate{Kind: "tool_call_update", ToolID: "first", Status: "completed", Text: "first result"})
		app.applyACPUpdate(sess, acpUpdate{Kind: "agent_message_chunk", Text: "final answer"})
		app.applyACPUpdate(sess, acpUpdate{Kind: "tool_call", ToolID: "third", ToolName: "read", Title: "third.txt"})
		app.acpFinish(sess, "acp-order", "end_turn", nil)
	})

	got := sess.turns.GetUntracked()[0]
	if len(got.Steps) != 3 {
		t.Fatalf("steps = %d, want three ordered blocks: %+v", len(got.Steps), got.Steps)
	}
	if len(got.Steps[0].Tools) != 1 || got.Steps[0].Tools[0].CallID != "first" || got.Steps[0].Text != "between tools" || got.Steps[0].TextAt != 1 {
		t.Fatalf("first block lost order or late update: %+v", got.Steps[0])
	}
	if len(got.Steps[1].Tools) != 1 || got.Steps[1].Tools[0].CallID != "second" || got.Steps[1].Text != "final answer" || got.Steps[1].TextAt != 1 {
		t.Fatalf("second block lost order: %+v", got.Steps[1])
	}
	if len(got.Steps[2].Tools) != 1 || got.Steps[2].Tools[0].CallID != "third" || got.Final != "final answer" {
		t.Fatalf("trailing tool block lost order or final answer: %+v, final=%q", got.Steps[2], got.Final)
	}
	content := replyMarkdown(got, true)
	if strings.Index(content, "first.txt") > strings.Index(content, "between tools") || strings.Index(content, "between tools") > strings.Index(content, "second.txt") || strings.Index(content, "second.txt") > strings.Index(content, "final answer") || strings.Index(content, "final answer") > strings.Index(content, "third.txt") {
		t.Fatalf("rendered process order = %q", content)
	}
	nodes := processNodes(app.processItems(sess, func() turn { return got }))
	visible := nodes[:0]
	for _, node := range nodes {
		if node.kind != processGroup || groupPresent(sess, func() turn { return got }, node) {
			visible = append(visible, node)
		}
	}
	if len(visible) != 5 || visible[0].kind != processGroup || visible[1].kind != processProse || visible[2].kind != processGroup || visible[3].kind != processProse || visible[4].kind != processGroup {
		t.Fatalf("chat process nodes = %+v, want tool group, prose, tool group, prose, tool group", visible)
	}
}

func TestCompletedACPToolAutoFolds(t *testing.T) {
	s := &session{openTools: map[string]bool{}}
	key := "session/tool/call"
	if !s.toolOpen(key, true) {
		t.Fatal("running tool should auto-open")
	}
	if s.toolOpen(key, false) {
		t.Fatal("completed tool should auto-fold until the user chooses")
	}
	s.openTools[key] = true
	if !s.toolOpen(key, false) {
		t.Fatal("explicit user choice should survive completion")
	}
}
