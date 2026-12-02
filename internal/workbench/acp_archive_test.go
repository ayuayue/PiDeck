//go:build !js && !android && !ios

package workbench

// Checks the ACP archive bounds.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"example.com/pideck/internal/apptext"
)

// TestACPArchiveTurns checks the oldest turns are dropped.
func TestACPArchiveTurns(t *testing.T) {
	arch := acpArchive{ID: "a", Turns: make([]turn, acpArchiveTurns+200)}
	for i := range arch.Turns {
		arch.Turns[i] = turn{ID: "t" + string(rune(i%26)), Prompt: "p"}
	}
	data, err := marshalACPArchive(arch)
	if err != nil {
		t.Fatal(err)
	}
	var got acpArchive
	if err := json.Unmarshal(data, &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Turns) != acpArchiveTurns {
		t.Fatalf("turns = %d, want %d", len(got.Turns), acpArchiveTurns)
	}
}

// TestACPArchiveBytes checks an oversized transcript is cut under the cap.
func TestACPArchiveBytes(t *testing.T) {
	huge := strings.Repeat("x", 9<<20)
	arch := acpArchive{ID: "a", Turns: []turn{{ID: "t1", Steps: []turnStep{{Text: huge}}}}}
	data, err := marshalACPArchive(arch)
	if err != nil {
		t.Fatal(err)
	}
	if len(data) > acpArchiveBytes {
		t.Fatalf("archive = %d bytes", len(data))
	}
	if !strings.Contains(string(data), "已截断") {
		t.Fatal("the oversized text was not marked as cut")
	}
}

// TestACPArchivePermissions checks remembered permissions survive the file.
func TestACPArchivePermissions(t *testing.T) {
	arch := acpArchive{ID: "a", Permissions: map[string]string{"run": "allow", "write": "reject"}}
	data, err := marshalACPArchive(arch)
	if err != nil {
		t.Fatal(err)
	}
	var got acpArchive
	if err := json.Unmarshal(data, &got); err != nil {
		t.Fatal(err)
	}
	if got.Permissions["run"] != "allow" || got.Permissions["write"] != "reject" {
		t.Fatalf("permissions = %+v", got.Permissions)
	}
}

// TestACPArchivePlaceholderTitle checks a chat conversation archived as "对话"
// takes its first prompt as the title, while a real title is kept.
func TestACPArchivePlaceholderTitle(t *testing.T) {
	project := t.TempDir()
	built, screen := railFixture(t, project)
	var writeErr error
	var fresh, kept string
	screen.Post(func() {
		dir := built.acpArchiveDir()
		if writeErr = os.MkdirAll(dir, 0o755); writeErr != nil {
			return
		}
		for _, arch := range []acpArchive{
			{ID: "acp-chat", Cwd: project, Title: apptext.T("对话"), Turns: []turn{{ID: "t1", Prompt: "帮我查一下这个报错"}}},
			{ID: "acp-named", Cwd: project, Title: "番茄鸡蛋面", Turns: []turn{{ID: "t1", Prompt: "帮我查一下这个报错"}}},
		} {
			raw, err := json.Marshal(arch)
			if err != nil {
				writeErr = err
				return
			}
			path := filepath.Join(dir, archiveName(arch.ID))
			if writeErr = os.WriteFile(path, raw, 0o644); writeErr != nil {
				return
			}
			read, ok := readACPArchiveFile(path)
			if !ok {
				writeErr = fmt.Errorf("archive %s did not read back", arch.ID)
				return
			}
			built.restoreACPArchive(read)
		}
		if s := built.byID["acp-chat"]; s != nil {
			fresh = s.title.GetUntracked()
		}
		if s := built.byID["acp-named"]; s != nil {
			kept = s.title.GetUntracked()
		}
	})
	screen.Settle()
	if writeErr != nil {
		t.Fatal(writeErr)
	}
	if fresh != "帮我查一下这个报错" {
		t.Fatalf("placeholder archive title = %q, want the first prompt", fresh)
	}
	if kept != "番茄鸡蛋面" {
		t.Fatalf("named archive title = %q, want the archived name", kept)
	}
}
