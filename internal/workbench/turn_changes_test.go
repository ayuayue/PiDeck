//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nsgo-dev/nsgo/ui/chat"
)

const recordedEditPatch = "--- src/note.txt\n+++ src/note.txt\n@@ -7,2 +7,2 @@\n unchanged\n-before\n+after\n"

func TestTurnChangesRestoreRecordedPatch(t *testing.T) {
	payload, err := json.Marshal(map[string]string{"diff": "-8 before\n+8 after", "patch": recordedEditPatch})
	if err != nil {
		t.Fatal(err)
	}
	live := toolRun{Name: "edit", Action: "编辑", Detail: "src/note.txt", Status: chat.Completed}
	live.withDetails(payload)
	history := mergeRun(toolRun{Action: live.Action, Detail: live.Detail}, toolRunFromResult(piMessage{ToolName: "edit", Details: payload}))
	for _, run := range []toolRun{live, history} {
		if run.Diff != strings.TrimSpace(recordedEditPatch) || run.Added != 1 || run.Removed != 1 {
			t.Fatalf("recorded patch lost or headers counted: %+v", run)
		}
		changes := turnChanges(turn{Steps: []turnStep{{Tools: []toolRun{run}}}})
		if len(changes) != 1 || changes[0].Path != "src/note.txt" || strings.Count(changes[0].Patch, "@@ -") != 1 || changes[0].Missing != 0 {
			t.Fatalf("recorded file change = %+v", changes)
		}
	}
}

func TestTurnChangesKeepEverySuccessfulEdit(t *testing.T) {
	path := strings.Repeat("long-directory/", 10) + "note.txt"
	edit := func(id, patch string) toolRun {
		return toolRun{CallID: id, Name: "edit", Action: "编辑", Detail: shorten(path, 90),
			filePaths: []string{path}, Diff: patch, Added: 1, Removed: 1, Status: chat.Completed}
	}
	first := strings.ReplaceAll(recordedEditPatch, "src/note.txt", path)
	second := strings.ReplaceAll(first, "-before\n+after", "-after\n+final")
	failed := edit("failed", second)
	failed.Status, failed.IsError = chat.Failed, true
	pending := edit("pending", second)
	pending.Status = chat.Running
	parent := toolRun{Name: "codemode", Status: chat.Completed, NestedRuns: []toolRun{edit("second", second), failed, pending}}
	changes := turnChanges(turn{Steps: []turnStep{{Tools: []toolRun{edit("first", first), parent}}}})
	if len(changes) != 1 || changes[0].Path != path || changes[0].Count != 2 || strings.Count(changes[0].Patch, "@@ -") != 2 {
		t.Fatalf("full path, nested or repeated change lost: %+v", changes)
	}
	if changes[0].Added != 2 || changes[0].Removed != 2 {
		t.Fatalf("failed/running calls counted: %+v", changes[0])
	}
}

func TestTurnChangesMissingPatchIsNotCurrentFile(t *testing.T) {
	run := toolRun{Name: "write", Action: "写入", Detail: "note.txt", Status: chat.Completed}
	changes := turnChanges(turn{Steps: []turnStep{{Tools: []toolRun{run}}}})
	if len(changes) != 1 || changes[0].Missing != 1 || changes[0].Patch != "" {
		t.Fatalf("unrecorded history should remain explicitly unavailable: %+v", changes)
	}
}

func TestTurnChangesReloadSeparateTurnsFromSessionFile(t *testing.T) {
	raw := func(value any) json.RawMessage {
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	var body strings.Builder
	encoder := json.NewEncoder(&body)
	patches := []string{recordedEditPatch, strings.ReplaceAll(recordedEditPatch, "-before\n+after", "-after\n+final")}
	for _, patch := range patches {
		for _, message := range []piMessage{
			{Role: "user", Content: raw("change the file")},
			{Role: "assistant", Content: raw([]piContent{{Type: "toolCall", ID: "edit", Name: "edit", Arguments: raw(map[string]string{"path": "src/note.txt"})}})},
			{Role: "toolResult", ToolCallID: "edit", ToolName: "edit", Details: raw(map[string]string{"patch": patch})},
		} {
			if err := encoder.Encode(map[string]any{"type": "message", "message": message}); err != nil {
				t.Fatal(err)
			}
		}
	}
	path := filepath.Join(t.TempDir(), "history.jsonl")
	if err := os.WriteFile(path, []byte(body.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	messages, err := sessionFileMessages(path)
	if err != nil {
		t.Fatal(err)
	}
	turns := turnsFromMessages(messages)
	if len(turns) != 2 {
		t.Fatalf("restored turns = %d, want 2", len(turns))
	}
	for i, turn := range turns {
		changes := turnChanges(turn)
		if len(changes) != 1 || changes[0].Patch != patches[i] || changes[0].Missing != 0 {
			t.Fatalf("turn %d did not retain its own recorded diff: %+v", i, changes)
		}
	}
}

func TestTurnChangesRetainsUnrecordedNestedSiblings(t *testing.T) {
	parent := toolRun{Name: "codemode", Diff: recordedEditPatch, Status: chat.Failed, IsError: true,
		NestedRuns: []toolRun{
			{Name: "edit", Action: "编辑", Detail: "src/note.txt", Status: chat.Completed},
			{Name: "write", Action: "写入", Detail: "other.txt", Status: chat.Completed},
		}}
	changes := turnChanges(turn{Steps: []turnStep{{Tools: []toolRun{parent}}}})
	if len(changes) != 2 || changes[0].Missing != 0 || changes[1].Path != "other.txt" || changes[1].Missing != 1 {
		t.Fatalf("successful edits or unrecorded siblings lost after wrapper failure: %+v", changes)
	}
	parent.NestedRuns = nil
	if changes := turnChanges(turn{Steps: []turnStep{{Tools: []toolRun{parent}}}}); len(changes) != 0 {
		t.Fatalf("a failed tool without successful children counted as a change: %+v", changes)
	}
}

func TestTurnChangesSplitPatchesByFullPath(t *testing.T) {
	other := strings.ReplaceAll(recordedEditPatch, "src/note.txt", "other/note.txt")
	// A wrapper may retain child patches while the child summaries have no result body.
	parent := toolRun{Name: "codemode", Diff: recordedEditPatch + other, Status: chat.Completed,
		NestedRuns: []toolRun{{Name: "edit", Action: "编辑", Detail: "src/note.txt", Status: chat.Completed}}}
	changes := turnChanges(turn{Steps: []turnStep{{Tools: []toolRun{parent}}}})
	if len(changes) != 2 || changes[0].Path != "src/note.txt" || changes[1].Path != "other/note.txt" {
		t.Fatalf("patch files mixed or duplicated: %+v", changes)
	}
	for _, change := range changes {
		if change.Count != 1 || change.Added != 1 || change.Removed != 1 || change.Missing != 0 || strings.Count(change.Patch, "@@ -") != 1 {
			t.Fatalf("file patch = %+v", change)
		}
	}
}
