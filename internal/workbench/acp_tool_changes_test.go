//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestACPFileDiffSurvivesArchive(t *testing.T) {
	content, err := json.Marshal([]map[string]any{{"type": "diff", "path": "src/note.txt", "oldText": "before\n", "newText": "after\n"}})
	if err != nil {
		t.Fatal(err)
	}
	patch := acpRecordedPatch(content)
	run := acpToolRun(acpUpdate{ToolID: "edit", ToolKind: "edit", Patch: patch}, chat.Completed)
	arch := acpArchive{Turns: []turn{{Steps: []turnStep{{Tools: []toolRun{run}}}}}}
	data, err := marshalACPArchive(arch)
	if err != nil {
		t.Fatal(err)
	}
	var restored acpArchive
	if err := json.Unmarshal(data, &restored); err != nil {
		t.Fatal(err)
	}
	changes := turnChanges(restored.Turns[0])
	if len(changes) != 1 || changes[0].Path != "src/note.txt" || changes[0].Added != 1 || changes[0].Removed != 1 ||
		!strings.Contains(changes[0].Patch, "-before\n+after\n") || changes[0].Missing != 0 {
		t.Fatalf("ACP archived change = %+v", changes)
	}
}

func TestRecordedTextPatchHunksAndPaths(t *testing.T) {
	for _, tc := range []struct {
		name, path, before, after string
		added, removed, hunks     int
	}{
		{"add", "new.txt", "", "new\n", 1, 0, 1},
		{"remove", "old.txt", "old\n", "", 0, 1, 1},
		{"no-final-newline", "space dir/中文.txt", "old", "new", 1, 1, 1},
		{"literal-b-directory", "b/note.txt", "old\n", "new\n", 1, 1, 1},
		{"quoted-tab", "a\tname.txt", "old\n", "new\n", 1, 1, 1},
		{"separate-hunks", "note.txt", "old\n" + strings.Repeat("same\n", 20) + "last\n", "new\n" + strings.Repeat("same\n", 20) + "end\n", 2, 2, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			patch := textChangePatch(tc.path, tc.before, tc.after)
			files := recordedFilePatches(patch)
			if len(files) != 1 || files[0].Path != tc.path || files[0].Added != tc.added || files[0].Removed != tc.removed || strings.Count(patch, "@@ -") != tc.hunks {
				t.Fatalf("patch = %q; files = %+v", patch, files)
			}
		})
	}
	if got := textChangePatch("large.txt", strings.Repeat("x", 2<<20), "new"); got != "" {
		t.Fatal("oversized original should not produce a fabricated diff")
	}
}
