//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestTurnChangeCardsOpenRecordedDiffAndCurrentEditor(t *testing.T) {
	path := strings.Repeat("long-directory/", 9) + "note.md"
	patch := strings.ReplaceAll(recordedEditPatch, "src/note.txt", path)
	tt := turn{ID: "cards-turn", Steps: []turnStep{{Tools: []toolRun{
		{Name: "edit", Action: "编辑", Detail: shorten(path, 90), filePaths: []string{path}, Diff: patch, Status: chat.Completed},
		{Name: "write", Action: "写入", Detail: "other/note.md", Status: chat.Completed},
	}}}}
	for _, dark := range []bool{false, true} {
		t.Run(fmt.Sprintf("dark=%t", dark), func(t *testing.T) {
			screen, a, ws, _ := navigationAuditFixture(t, dark, func(a *app, _ *workspace, s *session) core.Node {
				return a.changeSummary(s, func() turn { return tt })
			})
			file := filepath.Join(ws.Path, filepath.FromSlash(path))
			if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(file, []byte("# current file from a later turn\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			cards := screen.Query("id:turn-change-card")
			if len(cards) != 2 {
				t.Fatalf("visible file labels = %d, want 2", len(cards))
			}
			if !screen.Exists(`text:"note.md"`) || screen.Exists(`text:"修改 2 个文件"`) || screen.Exists(`text:"+1"`) {
				t.Fatal("the change row should show filenames without a summary or line counts")
			}
			root := screen.Find("id:audit-root").Frame
			for _, card := range cards {
				if card.Frame.Size.Width > 240 || card.Frame.Size.Height > 26 ||
					card.Frame.Origin.X+card.Frame.Size.Width > root.Origin.X+root.Size.Width-8 {
					t.Fatalf("card exceeds compact/narrow bounds: card=%+v root=%+v", card.Frame, root)
				}
			}
			screen.Focus("id:turn-change-0")
			screen.Key("return")
			if a.activePane.GetUntracked() != paneDiff || a.gitDiffPatch.GetUntracked() != patch {
				t.Fatal("file card did not open its recorded patch through the keyboard")
			}
			screen.Press("id:turn-change-edit-0")
			screen.WaitUntil(5*time.Second, func() bool {
				files := a.editor.files.GetUntracked()
				return len(files) == 1 && !files[0].Loading.GetUntracked()
			})
			f := a.editor.files.GetUntracked()[0]
			if !a.editor.open.GetUntracked() || f.Err.GetUntracked() != "" || f.Text.GetUntracked() != "# current file from a later turn\n" {
				t.Fatalf("edit did not open the current file directly: text=%q error=%q", f.Text.GetUntracked(), f.Err.GetUntracked())
			}
			if a.activePane.GetUntracked() != "" || len(screen.Query("id:file-preview")) != 0 {
				t.Fatal("editing opened a preview instead of the editor")
			}
		})
	}
}

func TestTurnChangeCardsWindowLargeSummaries(t *testing.T) {
	var tools []toolRun
	for i := range 300 {
		tools = append(tools, toolRun{Name: "write", Action: "写入", Detail: fmt.Sprintf("dir/file-%03d.go", i), Status: chat.Completed})
	}
	tt := turn{ID: "many-changes", Steps: []turnStep{{Tools: tools}}}
	screen, _, _, _ := navigationAuditFixture(t, false, func(a *app, _ *workspace, s *session) core.Node {
		return a.changeSummary(s, func() turn { return tt })
	})
	if got := len(screen.Query("id:turn-change-card")); got != 3 {
		t.Fatalf("collapsed summary renders %d cards, want 3", got)
	}
	screen.Press("id:turn-changes-more")
	screen.Find("id:turn-change-list")
	if got := len(screen.Query("id:turn-change-card")); got == 0 || got >= 300 {
		t.Fatalf("expanded summary renders %d cards; expected a bounded window", got)
	}
	list := screen.Find("id:turn-change-list").Frame
	for _, edit := range screen.Query("id:turn-change-edit-0") {
		if edit.Frame.Origin.X+edit.Frame.Size.Width > list.Origin.X+list.Size.Width-16 {
			t.Fatalf("edit action overlaps the list scrollbar: edit=%+v list=%+v", edit.Frame, list)
		}
	}
	screen.Press("id:turn-changes-more")
	if got := len(screen.Query("id:turn-change-card")); got != 3 {
		t.Fatalf("collapsed summary renders %d cards after closing, want 3", got)
	}
}
