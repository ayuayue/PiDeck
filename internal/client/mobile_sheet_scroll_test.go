package client

import (
	"fmt"
	"strings"
	"testing"

	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileReviewDetailScrollsLongDiscussion(t *testing.T) {
	for _, height := range []core.Points{360, 568} {
		t.Run(fmt.Sprint(height), func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a := newMobileApp(cx)
				a.reviewDetail.Set(remotewire.ReviewDetail{
					Item:     remotewire.ReviewItem{Number: 1, Kind: "pr", State: "OPEN", Title: "Long discussion"},
					Body:     strings.Repeat("A detailed paragraph that wraps on a phone.\n\n", 30),
					Comments: []remotewire.ReviewComment{{Author: "reviewer", Body: "Last discussion comment"}},
				})
				a.reviewDetailOpen.Set(true)
				return a.reviewDetailSheet()
			}, nsgotest.Size(320, height), nsgotest.Environment(core.Environment{ReduceMotion: true}))
			scroll := app.Find("id:mobile-review-detail-scroll")
			viewport := scroll.WindowFrame()
			if viewport.Size.Height <= 0 || viewport.Origin.Y < 0 || viewport.Origin.Y+viewport.Size.Height > height {
				t.Fatalf("review viewport escapes the phone: %v", viewport)
			}
			app.Scroll("id:mobile-review-detail-scroll", 240)
			if app.Find("id:mobile-review-detail-scroll").Offset.Y <= 0 {
				t.Fatal("long review ignored a scroll gesture")
			}
			app.ScrollIntoView("id:mobile-review-comment")
			input := app.Find("id:mobile-review-comment").WindowFrame()
			if input.Origin.X+input.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+0.5 {
				t.Fatalf("review input lacks scrollbar inset: input=%v viewport=%v", input, viewport)
			}
			app.ScrollIntoView("id:mobile-review-approve")
			app.Press("id:mobile-review-approve")
			app.ScrollIntoView("id:mobile-review-confirm")
			app.Find("id:mobile-review-confirm")
			app.Find("id:mobile-review-send")
		})
	}
}

func TestMobileFilesLoadEveryBatch(t *testing.T) {
	for _, mention := range []bool{false, true} {
		t.Run(fmt.Sprint(mention), func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			files := make([]remotewire.File, 605)
			for i := range files {
				files[i] = remotewire.File{Path: fmt.Sprintf("src/file%03d.go", i), Size: 10}
			}
			var a *mobileApp
			app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newMobileApp(cx)
				a.active.Set("s1")
				a.filesOpen.Set(true)
				a.filesProject.Set("project")
				a.filesMention.Set(mention)
				a.filesList.Set(files)
				return a.filesSheet()
			}, nsgotest.Size(320, 568), nsgotest.Environment(core.Environment{ReduceMotion: true}))
			checkRows := func(want int) {
				t.Helper()
				if got := len(app.QueryMounted("id:mobile-file")); got != want {
					t.Fatalf("file rows = %d, want %d", got, want)
				}
			}
			checkRows(300)
			app.Find("text:300 / 605")
			app.Scroll("id:mobile-files-scroll", 100)
			if app.Find("id:mobile-files-scroll").Offset.Y <= 0 {
				t.Fatal("file list ignored a scroll gesture")
			}
			// Report the platform offset for distant rows instead of animating
			// thousands of ten-point drag frames through the entire file tree.
			revealLast := func(selector string) {
				t.Helper()
				scroll := app.Find("id:mobile-files-scroll")
				viewport, target := scroll.WindowFrame(), app.Find(selector).WindowFrame()
				offset := scroll.Offset
				offset.Y += max(0, target.Origin.Y+target.Size.Height-viewport.Origin.Y-viewport.Size.Height)
				app.ScrollTo("id:mobile-files-scroll", offset)
				app.Settle()
			}
			for _, count := range []int{600, 605} {
				revealLast("id:mobile-files-more")
				app.Press("id:mobile-files-more")
				checkRows(count)
			}
			if len(app.QueryMounted("id:mobile-files-more")) != 0 {
				t.Fatal("load more remains after all files are visible")
			}
			revealLast("id:mobile-file >> nth=604")
			viewport := app.Find("id:mobile-files-scroll").WindowFrame()
			last := app.Find("id:mobile-file >> nth=604").WindowFrame()
			if last.Origin.Y < viewport.Origin.Y || last.Origin.Y+last.Size.Height > viewport.Origin.Y+viewport.Size.Height+0.5 ||
				last.Origin.X+last.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+0.5 {
				t.Fatalf("last file escapes the inset viewport: last=%v viewport=%v", last, viewport)
			}
			if mention {
				app.Press("id:mobile-file >> nth=604")
				if a.draft.GetUntracked() != "@src/file604.go " {
					t.Fatalf("last file was not inserted: %q", a.draft.GetUntracked())
				}
			}
			app.Post(func() { a.filesOpen.Set(false) })
			app.Settle()
			app.Post(func() { a.filesOpen.Set(true) })
			app.Settle()
			checkRows(300)
			inputID := app.Find("id:mobile-files-filter").ID
			app.Type("id:mobile-files-filter", "file604")
			checkRows(1)
			if input := app.Find("id:mobile-files-filter"); input.ID != inputID || !input.Focused {
				t.Fatal("filtering rebuilt or unfocused the file input")
			}
			app.Find("text:file604.go")
			app.Clear("id:mobile-files-filter")
			checkRows(300)
		})
	}
}
