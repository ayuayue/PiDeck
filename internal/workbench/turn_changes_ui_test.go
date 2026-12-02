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

func TestTurnChangeCardsPreviewFollowsTranscriptWidth(t *testing.T) {
	_, screen, s := chatDesignFixture(t, 0)
	screen.Resize(860, 960)
	const count = 12
	tools := make([]toolRun, count)
	for i := range tools {
		tools[i] = toolRun{Name: "write", Action: "写入", Detail: fmt.Sprintf("dir/file-%02d-check-results.go", i), Status: chat.Completed}
	}
	screen.Post(func() {
		s.turns.Set([]turn{{ID: "changes", Prompt: "修改文件", Final: "已完成", Status: chat.Completed,
			Steps: []turnStep{{Tools: tools}}}})
	})
	screen.Settle()
	checkPreview := func() int {
		t.Helper()
		cards := screen.Query("id:turn-change-card")
		more := screen.Find("id:turn-changes-more")
		if len(cards) == 0 || len(cards) >= count || more.Props.Label != "更多" {
			t.Fatalf("preview has %d cards and disclosure %q, want files and 更多", len(cards), more.Props.Label)
		}
		for _, card := range cards {
			file, disclosure := card.Bounds(), more.Bounds()
			if file.Origin.Y != disclosure.Origin.Y || file.Origin.X+file.Size.Width > disclosure.Origin.X {
				t.Fatalf("preview has a card outside the first row: card=%+v more=%+v", file, disclosure)
			}
		}
		return len(cards)
	}
	narrow := checkPreview()
	first := screen.Find("id:turn-change-0").Bounds()
	screen.Press("id:turn-changes-more")
	more := screen.Find("id:turn-changes-more")
	last := screen.Find("id:turn-change-11").Bounds()
	if got := screen.Find("id:turn-change-0").Bounds(); got.Origin.X != first.Origin.X || got.Size != first.Size || more.Props.Label != "收起" || last.Origin.Y <= got.Origin.Y {
		t.Fatalf("expanded files did not add rows below the preview: first=%+v now=%+v last=%+v disclosure=%q", first, got, last, more.Props.Label)
	}
	screen.Resize(1680, 960)
	if got := screen.Find("id:turn-changes-more").Props.Label; got != "收起" {
		t.Fatalf("resizing closed the expanded rows: disclosure=%q", got)
	}
	screen.Find("id:turn-change-11")
	screen.Press("id:turn-changes-more")
	if wide := checkPreview(); wide <= narrow {
		t.Fatalf("wide preview has %d files, want more than the narrow preview (%d)", wide, narrow)
	}
	screen.Post(func() {
		s.turns.Set([]turn{{ID: "changes", Prompt: "修改文件", Final: "已完成", Status: chat.Completed,
			Steps: []turnStep{{Tools: tools[:4]}}}})
	})
	screen.Settle()
	if got := len(screen.Query("id:turn-change-card")); got != 4 || screen.Exists("id:turn-changes-more") {
		t.Fatalf("four files fit in the wide row, got %d cards or an unnecessary disclosure", got)
	}
}

func TestTurnChangeCardsWindowLargeSummaries(t *testing.T) {
	const count = 300
	tools := make([]toolRun, count)
	for i := range tools {
		tools[i] = toolRun{Name: "write", Action: "写入", Detail: fmt.Sprintf("dir/f%03d.go", i), Status: chat.Completed}
	}
	tt := turn{ID: "many-changes", Steps: []turnStep{{Tools: tools}}}
	screen, _, _, _ := navigationAuditFixture(t, false, func(a *app, _ *workspace, s *session) core.Node {
		return a.changeSummary(s, func() turn { return tt })
	})
	preview := len(screen.Query("id:turn-change-card"))
	screen.Press("id:turn-changes-more")
	list := screen.Find("id:turn-change-list")
	cards := screen.Query("id:turn-change-list >> id:turn-change-card")
	if len(cards) < 2 || len(cards)+preview >= count {
		t.Fatalf("expanded summary renders %d cards; expected a bounded window of rows", len(cards)+preview)
	}
	if first, second := cards[0].Bounds(), cards[1].Bounds(); first.Origin.Y != second.Origin.Y || first.Origin.X >= second.Origin.X {
		t.Fatalf("expanded files are not tiled horizontally: first=%+v second=%+v", first, second)
	}
	for _, card := range cards {
		file, viewport := card.Bounds(), list.Bounds()
		if file.Origin.X+file.Size.Width > viewport.Origin.X+viewport.Size.Width-16 {
			t.Fatalf("card overlaps the list scrollbar: card=%+v list=%+v", file, viewport)
		}
	}
	screen.ScrollTo("id:turn-change-list", core.Point{Y: list.Content.Height - list.Frame.Size.Height})
	screen.Find("id:turn-change-edit-299")
	screen.Press("id:turn-changes-more")
	if got := len(screen.Query("id:turn-change-card")); got != preview {
		t.Fatalf("collapsed summary renders %d cards after closing, want %d", got, preview)
	}
}
