//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestPiSubagentsBackgroundNotificationsReplay(t *testing.T) {
	for _, tc := range []struct{ status, want string }{
		{"completed", "已完成"}, {"failed", "失败"}, {"stopped", "已停止"}, {"paused", "等待中"},
	} {
		t.Run(tc.status, func(t *testing.T) {
			raw := `[
    {"role":"user","content":"review"},
    {"role":"assistant","content":[{"type":"toolCall","id":"dispatch","name":"subagent","arguments":{"agent":"reviewer","task":"Check changes","async":true}}]},
    {"role":"toolResult","toolCallId":"dispatch","toolName":"subagent","content":"Async: reviewer [job-1]","details":{"mode":"single","asyncId":"job-1","runId":"job-1","results":[]}},
    {"role":"custom","customType":"subagent-notify","content":"Background task ` + tc.status + `: **reviewer**\n\nFirst line\nSecond line","details":{"runs":[{"runId":"job-1","agent":"reviewer","status":"` + tc.status + `"}]}}
   ]`
			var messages []piMessage
			if err := json.Unmarshal([]byte(raw), &messages); err != nil {
				t.Fatal(err)
			}
			turns := turnsFromMessages(messages)
			entries := delegations(turns, nil)
			if len(entries) != 1 || entries[0].state != tc.want {
				t.Fatalf("entries = %+v, want %s", entries, tc.want)
			}
			if entries[0].Output != "Background task "+tc.status+": **reviewer**\n\nFirst line\nSecond line" {
				t.Fatalf("completion output = %q", entries[0].Output)
			}
			// A stale live receipt must not undo the replayed notification.
			entries = delegations(turns, turns[0].Steps[0].Tools)
			if entries[0].state != tc.want || entries[0].turnID != turns[0].ID || entries[0].Output == "Async: reviewer [job-1]" {
				t.Fatalf("stale receipt = %+v", entries[0])
			}
		})
	}
}

func TestPiSubagentsReceiptRemainsActive(t *testing.T) {
	for _, details := range []string{`{"mode":"single","asyncId":"job-1","results":[]}`, `{}`} {
		run := toolRunFromResult(piMessage{ToolName: "subagent", ToolCallID: "dispatch", Content: json.RawMessage(`"Async: reviewer [job-1]"`), Details: json.RawMessage(details)})
		run.Action = "子代理"
		entries := delegations([]turn{{ID: "source", Steps: []turnStep{{Tools: []toolRun{run}}}}}, nil)
		if len(entries) != 1 || entries[0].state != "已转入后台" {
			t.Fatalf("receipt = %+v", entries)
		}
	}
}

func TestPiSubagentsBatchAndUnknownNotifications(t *testing.T) {
	runs := []toolRun{
		{CallID: "one", Name: "subagent", Action: "子代理", Status: chat.Completed, Output: "Async: reviewer [job-1]"},
		{CallID: "two", Name: "subagent", Action: "工作流", Status: chat.Completed, Output: "Async workflow: review [job-2]"},
	}
	msg := piMessage{Role: "custom", CustomType: "subagent-notify", Details: json.RawMessage(`{"runs":[{"runId":"job-1","status":"completed"},{"runId":"job-2","status":"failed"},{"runId":"unknown","status":"completed"}]}`)}
	turns := []turn{{ID: "source", Steps: []turnStep{{Tools: runs}, {Text: "Batch results\n\nReview passed\nWorkflow failed", Subagents: piSubagentNotices(msg)}}}}
	entries := delegations(turns, runs)
	if len(entries) != 2 || entries[0].state != "已完成" || entries[1].state != "失败" {
		t.Fatalf("batch entries = %+v", entries)
	}
	for _, entry := range entries {
		if entry.Output != turns[0].Steps[1].Text || entry.turnID != "source" {
			t.Fatalf("batch result = %+v", entry)
		}
	}
}

func TestPiSubagentsRejectsMalformedNotifications(t *testing.T) {
	for _, details := range []string{
		`{`, `null`, `{"runs":{}}`, `{"runs":[{"runId":"job-1","status":"running"}]}`,
		`{"runs":[{"runId":"","status":"completed"}]}`, `{"runs":[{"runId":"../other","status":"completed"}]}`,
		`{"runs":[{"runId":"` + strings.Repeat("a", 129) + `","status":"completed"}]}`,
	} {
		msg := piMessage{Role: "custom", CustomType: "subagent-notify", Details: json.RawMessage(details)}
		if got := piSubagentNotices(msg); len(got) != 0 {
			t.Fatalf("accepted %s: %+v", details, got)
		}
	}
}

func TestPiSubagentsToolClassification(t *testing.T) {
	for _, tc := range []struct{ args, action, detail string }{
		{`{"agent":"reviewer","task":"Check"}`, "子代理", "reviewer · Check"},
		{`{"args":{"agent":"reviewer","task":"Check"}}`, "子代理", "reviewer · Check"},
		{`{"workflow":true,"task":"Check"}`, "工作流", "Check"},
		{`{"args":{"workflow":"review.ts"}}`, "工作流", "review.ts"},
		{`{"workflow":"review.ts","args":{"agent":"not a dispatch"}}`, "工作流", "review.ts"},
		{`{"workflowScriptPath":"legacy.ts"}`, "工作流", "legacy.ts"},
		{`{"args":{"action":"wait","runId":"job-1"}}`, "subagent", ""},
		{`{"action":"status","workflow":true}`, "subagent", ""},
		{`{"args":{"action":"resume","runId":"old-job","task":"Continue review"}}`, "子代理", "Continue review"},
	} {
		action, detail := toolTarget("subagent", json.RawMessage(tc.args))
		if action != tc.action || (tc.detail != "" && detail != tc.detail) {
			t.Errorf("%s => %q, %q; want %q, %q", tc.args, action, detail, tc.action, tc.detail)
		}
	}
}

func TestPiSubagentsHeldLaunchAndResumeReplay(t *testing.T) {
	for _, tc := range []struct {
		name, args, details string
		want                int
	}{
		{"held", `{"agent":"reviewer","task":"Review"}`, `{"mode":"management","results":[],"heldLaunch":"Would launch reviewer."}`, 0},
		{"held-without-mode", `{"agent":"reviewer","task":"Review"}`, `{"heldLaunch":"Would launch reviewer."}`, 0},
		{"management", `{"agent":"reviewer","task":"Review"}`, `{"mode":"management","results":[]}`, 0},
		{"attached-guide", `{"agent":"reviewer","task":"Review"}`, `{"mode":"single","asyncId":"new-job","guide":{"attached":true},"results":[]}`, 1},
		{"resume", `{"args":{"action":"resume","runId":"old-job","task":"Continue review"}}`, `{"mode":"single","runId":"new-job","asyncId":"new-job","results":[]}`, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			call := newToolRun("dispatch", "subagent", json.RawMessage(tc.args))
			result := toolRunFromResult(piMessage{ToolName: "subagent", ToolCallID: "dispatch", Content: json.RawMessage(`"Launch response"`), Details: json.RawMessage(tc.details)})
			run := mergeRun(call, result)
			live := delegations([]turn{{ID: "source"}}, []toolRun{run})
			messages := []piMessage{
				{Role: "user", Content: json.RawMessage(`"Review changes"`)},
				{Role: "assistant", Content: json.RawMessage(`[{"type":"toolCall","id":"dispatch","name":"subagent","arguments":` + tc.args + `}]`)},
				{Role: "toolResult", ToolName: "subagent", ToolCallID: "dispatch", Content: json.RawMessage(`"Launch response"`), Details: json.RawMessage(tc.details)},
				{Role: "custom", CustomType: "subagent-notify", Content: json.RawMessage(`"New task completed"`), Details: json.RawMessage(`{"runs":[{"runId":"old-job","status":"failed"},{"runId":"new-job","status":"completed"}]}`)},
			}
			replayed := delegations(turnsFromMessages(messages), nil)
			if len(live) != tc.want || len(replayed) != tc.want {
				t.Fatalf("live=%+v replay=%+v; want %d tasks", live, replayed, tc.want)
			}
			if tc.want == 1 && (live[0].state != "已转入后台" || replayed[0].state != "已完成") {
				t.Fatalf("wrong lifecycle: live=%+v replay=%+v", live, replayed)
			}
		})
	}
	approval := newToolRun("approval", "subagent_launch", json.RawMessage(`{"task":"Review"}`))
	approval.Status = chat.Completed
	if got := delegations([]turn{{ID: "source", Steps: []turnStep{{Tools: []toolRun{approval}}}}}, nil); len(got) != 0 {
		t.Fatalf("deferred approval hook created a task: %+v", got)
	}
}

func TestPiSubagentsForegroundRetainsOnlySessionReference(t *testing.T) {
	var run toolRun
	run.Name = "subagent"
	run.withDetails(json.RawMessage(`{"mode":"single","runId":"foreground-1","results":[{"sessionFile":"/fixture/child.jsonl","messages":[{"content":"private child transcript"}]}]}`))
	if run.subagentSession() != "/fixture/child.jsonl" || run.subagentID() != "" {
		t.Fatalf("foreground result = %+v", run)
	}
	raw, err := json.Marshal(run)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "private child transcript") {
		t.Fatal("retained child transcript in tool metadata")
	}
	run.withDetails(json.RawMessage(`{"mode":"parallel","results":[{"sessionFile":"/fixture/one.jsonl"},{"sessionFile":"/fixture/two.jsonl"}]}`))
	if run.subagentSession() != "" {
		t.Fatal("multiple results arbitrarily chose a child")
	}
}

func TestPiSubagentsForegroundDoesNotBorrowOtherDelegateIDs(t *testing.T) {
	for _, output := range []string{"Reviewed runId `del_1` successfully.", "Agent ID: child-run\nResult passed."} {
		run := toolRun{CallID: "foreground", Name: "subagent", Action: "子代理", Status: chat.Completed, Output: output}
		entries := delegations([]turn{{ID: "source", Steps: []turnStep{{Tools: []toolRun{run}}}}}, nil)
		if run.subagentID() != "" || len(entries) != 1 || entries[0].state != "已完成" {
			t.Fatalf("foreground result misclassified: %+v", entries)
		}
	}
	legacy := toolRun{Name: "subagent", Output: "The async run is detached\nrunId `legacy_1`"}
	if legacy.subagentID() != "legacy_1" {
		t.Fatal("lost legacy detached correlation")
	}
}

func TestPiSubagentsIgnoresUnrelatedNotificationDetails(t *testing.T) {
	for _, kind := range []string{"other-plugin", ""} {
		msg := piMessage{Role: "custom", CustomType: kind, Content: json.RawMessage(`"Background task completed: **reviewer**"`), Details: json.RawMessage(`{"runs":[{"runId":"job-1","status":"completed"}]}`)}
		turns := turnsFromMessages([]piMessage{{Role: "user", Content: json.RawMessage(`"review"`)}, {Role: "assistant", Content: json.RawMessage(`[{"type":"toolCall","id":"dispatch","name":"subagent","arguments":{"agent":"reviewer","task":"Check"}}]`)}, {Role: "toolResult", ToolName: "subagent", ToolCallID: "dispatch", Content: json.RawMessage(`"Async: reviewer [job-1]"`)}, msg})
		entries := delegations(turns, nil)
		if len(entries) != 1 || entries[0].state != "已转入后台" {
			t.Fatalf("unrelated custom type %q settled run: %+v", kind, entries)
		}
	}
}
