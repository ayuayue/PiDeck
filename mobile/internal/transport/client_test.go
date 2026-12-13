package transport

import (
	"encoding/json"
	"testing"

	"pideck/mobile/internal/client"
)

func TestMessagesAttachesToolRows(t *testing.T) {
	const fixture = `[
		{"id":"u1","role":"user","text":"查一下"},
		{"id":"a1","role":"assistant","text":"先读文件","thinking":"需要看实现","timestamp":1},
		{"id":"t1","role":"tool","text":"read_file","meta":{"toolName":"read_file","status":"ok","args":{"path":"a.go","line":3},"fullText":"package a"}},
		{"id":"a2","role":"assistant","text":"读完了","stopReason":"stop"}
	]`
	var objects []client.Object
	if err := json.Unmarshal([]byte(fixture), &objects); err != nil {
		t.Fatal(err)
	}
	msgs, err := projectMessages(objects)
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 3 {
		t.Fatalf("tool rows must merge into the turn, got %d messages", len(msgs))
	}
	if len(msgs[1].Tools) != 1 {
		t.Fatalf("assistant turn should carry the tool row, got %+v", msgs[1])
	}
	tool := msgs[1].Tools[0]
	if tool.Name != "read_file" || tool.Output != "package a" || tool.Detail != `{"line":3,"path":"a.go"}` {
		t.Fatalf("tool meta not parsed: %+v", tool)
	}
	if msgs[1].Thinking != "需要看实现" {
		t.Fatalf("thinking not parsed: %q", msgs[1].Thinking)
	}
}
