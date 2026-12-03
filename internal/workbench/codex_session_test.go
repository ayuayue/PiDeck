//go:build !js && !android && !ios

package workbench

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/ui/chat"

	"example.com/pideck/internal/orchestration"
)

func TestCodexAppServerProtocol(t *testing.T) {
	t.Setenv("PIDECK_CODEX_APP_SERVER_FIXTURE", "1")
	var updates []acpUpdate
	c, err := startExternalAgent(t.TempDir(), os.Args[0], []string{"-test.run=^TestCodexAppServerFixture$"}, nil,
		&codexSession{settings: codexLaunchSettings{model: "example", effort: "high", readOnly: true}},
		acpHooks{update: func(update acpUpdate) { updates = append(updates, update) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.stop)
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if _, err := c.initializeContext(ctx); err != nil {
		t.Fatal(err)
	}
	sid, state, err := c.newSession(t.TempDir())
	if err != nil || sid != "thread-1" {
		t.Fatalf("thread start: %q %v", sid, err)
	}
	selection := orchestration.Selection{Backend: "native", Instance: codexNativeID, Model: "example", Thinking: "high"}
	if effective, err := applyDelegationConfig(ctx, selection, nil, c, sid, state.Options); err != nil || effective.Backend != selection.Backend || effective.Instance != selection.Instance || effective.Model != selection.Model || effective.Thinking != selection.Thinking {
		t.Fatalf("confirmed selection: %+v %v", effective, err)
	}
	stop, err := c.prompt(sid, "hello")
	if err != nil || stop != "end_turn" {
		t.Fatalf("native prompt: %q %v", stop, err)
	}
	var answer string
	for _, u := range updates {
		if u.Kind == "agent_message_chunk" {
			answer += u.Text
		}
	}
	if answer != "hello back" {
		t.Fatalf("projected reply = %q", answer)
	}
	_, history, err := c.loadNativeSession(sid, t.TempDir(), acpHooks{})
	if err != nil || len(history) != 1 || history[0].Prompt != "original prompt" {
		t.Fatalf("native resume: %+v %v", history, err)
	}
}

func TestCodexAppServerFixture(t *testing.T) {
	if os.Getenv("PIDECK_CODEX_APP_SERVER_FIXTURE") != "1" {
		return
	}
	scanner, out := bufio.NewScanner(os.Stdin), json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		var msg struct {
			ID      int                        `json:"id"`
			Method  string                     `json:"method"`
			Params  map[string]json.RawMessage `json:"params"`
			Version string                     `json:"jsonrpc"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil {
			t.Fatal(err)
		}
		if msg.Version != "" {
			t.Fatal("unexpected ACP envelope")
		}
		write := func(s string) {
			if err := out.Encode(json.RawMessage(s)); err != nil {
				t.Fatal(err)
			}
		}
		thread := `{"thread":{"id":"thread-1"},"model":"example","reasoningEffort":"high"}`
		result := "{}"
		switch msg.Method {
		case "initialize":
		case "initialized":
			continue
		case "thread/start":
			if string(msg.Params["sandbox"]) != `"read-only"` {
				t.Fatalf("launch configuration: %v", msg.Params)
			}
			result = thread
		case "thread/resume":
			var threadID string
			if err := json.Unmarshal(msg.Params["threadId"], &threadID); err != nil {
				t.Fatal(err)
			}
			if threadID == os.Getenv("PIDECK_CODEX_MISSING_ROLLOUT") {
				if err := out.Encode(map[string]any{"id": msg.ID, "error": map[string]any{
					"code": -32600, "message": "no rollout found for thread id thread-1",
				}}); err != nil {
					t.Fatal(err)
				}
				continue
			}
			if string(msg.Params["threadId"]) != `"thread-1"` {
				t.Fatal("resume used the wrong thread")
			}
			result = thread
		case "thread/turns/list":
			result = `{"data":[{"id":"history","status":"completed","items":[{"type":"userMessage","content":[{"type":"text","text":"original prompt"}]},{"type":"agentMessage","text":"old answer"}]}]}`
		case "model/list":
			result = `{"data":[{"model":"example","displayName":"Example","supportedReasoningEfforts":[{"reasoningEffort":"high"}]}]}`
		case "turn/start":
			if string(msg.Params["model"]) != `"example"` || string(msg.Params["effort"]) != `"high"` || len(msg.Params["input"]) == 0 {
				t.Fatalf("turn configuration: %v", msg.Params)
			}
			write(`{"method":"turn/started","params":{"threadId":"thread-1","turn":{"id":"turn-1","status":"inProgress"}}}`)
			write(`{"method":"item/agentMessage/delta","params":{"threadId":"thread-1","turnId":"turn-1","itemId":"msg","delta":"hello back"}}`)
			write(`{"method":"item/completed","params":{"threadId":"thread-1","turnId":"turn-1","item":{"id":"msg","type":"agentMessage","text":"hello back"}}}`)
			write(`{"method":"turn/completed","params":{"threadId":"thread-1","turn":{"id":"turn-1","status":"completed"}}}`)
			result = `{"turn":{"id":"turn-1","status":"inProgress"}}`
		default:
			t.Fatalf("unexpected method %s", msg.Method)
		}
		if err := out.Encode(map[string]any{"id": msg.ID, "result": json.RawMessage(result)}); err != nil {
			t.Fatal(err)
		}
	}
}

func installCodexFixture(t *testing.T) {
	t.Helper()
	t.Setenv("PIDECK_CODEX_APP_SERVER_FIXTURE", "1")
	dir := t.TempDir()
	name, code := "codex", "#!/bin/sh\nexec "+shellQuote(os.Args[0])+" '-test.run=^TestCodexAppServerFixture$'\n"
	if filepath.Separator == '\\' {
		name, code = "codex.cmd", "@echo off\r\n\""+os.Args[0]+"\" -test.run=^^TestCodexAppServerFixture$\r\n"
	}
	if err := os.WriteFile(filepath.Join(dir, name), []byte(code), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
}

func TestAgentHandoffPreservesSourceAndStagesContext(t *testing.T) {
	a, screen, parent, _, _ := orchestrationFixture(t)
	var child *session
	screen.Post(func() {
		parent.turns.Set([]turn{{ID: "old", Status: chat.Completed, Prompt: "user question", Final: "old answer"}})
		parent.draft.Set("new request")
		preset := nativeCodexPreset()
		child = a.chooseSessionAgent(parent, &preset)
	})
	screen.Settle()
	if child == nil || child == parent || child.acpPreset != codexNativeID || child.acp != nil || child.acpSID != "" {
		t.Fatalf("handoff did not create an independent Codex session: %v", child)
	}
	draft := child.draft.GetUntracked()
	if !strings.Contains(draft, "user question") || !strings.Contains(draft, "old answer") || !strings.HasSuffix(draft, "new request") {
		t.Fatalf("handoff draft = %q", draft)
	}
	if parent.draft.GetUntracked() != "new request" || len(parent.turns.GetUntracked()) != 1 ||
		a.organization.GetUntracked().Links[child.ID].Parent != parent.ID {
		t.Fatal("handoff changed source data or lost session linkage")
	}
}
