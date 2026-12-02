//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestFileSearchFitsShortWindow(t *testing.T) {
	for _, lang := range []string{"fr-FR", "ru-RU"} {
		for _, scale := range []float32{1, 2} {
			for _, size := range []core.Size{{Width: 960, Height: 640}, {Width: 760, Height: 520}} {
				for _, full := range []bool{false, true} {
					t.Run(fmt.Sprintf("%s/%.0fx/%.0fx%.0f/full=%t", lang, scale, size.Width, size.Height, full), func(t *testing.T) {
						previousLang := apptext.CurrentLanguage()
						apptext.SetLanguage(lang)
						t.Cleanup(func() { apptext.SetLanguage(previousLang) })
						var a *app
						screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
							cx.SetTheme(viewkit.Theme())
							a = &app{cx: cx, langRev: core.NewSignal(cx, 0), activeID: core.NewSignal(cx, ""),
								files:          &fileTree{root: core.NewSignal(cx, "fixture-project")},
								fileSearchOpen: core.NewSignal(cx, true), fileSearchQuery: core.NewSignal(cx, "needle"),
								fileSearchBusy: core.NewSignal(cx, false), fileSearchRev: core.NewSignal(cx, 0),
								fileSearchRoot: "fixture-project"}
							if full {
								for i := 0; i < fileSearchMaxHits; i++ {
									a.fileSearchHits = append(a.fileSearchHits, fileHit{
										File: fmt.Sprintf("%sfile-%03d.md", strings.Repeat("long-folder/", 5), i/5),
										Line: 50000 + i, Col: 1, Text: strings.Repeat("needle result text ", 10)})
								}
							}
							return core.View{Style: ui.FillRest, Children: []core.Node{a.fileSearchDialog()}}
						}, nsgotest.Size(size.Width, size.Height), nsgotest.Environment(core.Environment{
							OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: lang}))
						frame := dialogInside(t, screen, "id:file-search", size.Width, size.Height)
						if frame.Size.Height > size.Height-40+1 {
							t.Fatalf("file search ignores the window inset: dialog=%v window=%v", frame, size)
						}
						closeBefore := dialogInside(t, screen, "id:file-search-close", size.Width, size.Height)
						dialogInside(t, screen, "id:file-search-go", size.Width, size.Height)
						input := screen.Find("id:file-search-input")
						if input.Input.Content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
							t.Fatalf("search input clips a scaled text line: content=%v scale=%v", input.Input.Content, scale)
						}
						screen.Type("id:file-search-input", " draft")
						input = screen.Find("id:file-search-input")
						inputID, query := input.ID, input.Text
						onNativeUI(t, screen, a, func() { a.fileSearchBusy.Set(true) })
						onNativeUI(t, screen, a, func() { a.fileSearchBusy.Set(false) })
						input = screen.Find("id:file-search-input")
						if input.ID != inputID || input.Text != query || !input.Focused {
							t.Fatal("file search refresh replaced the query input or lost its draft")
						}
						if full {
							if got := screen.Find("id:file-search-summary").Text; got != apptext.T("找到 %d 处，共 %d 个文件", fileSearchMaxHits, fileSearchMaxHits/5) {
								t.Fatalf("result summary lost matches: %q", got)
							}
							scroll := screen.Find("id:file-search-results")
							viewport := scroll.Bounds()
							if viewport.Size.Height <= 0 || scroll.Content.Height <= viewport.Size.Height+1 {
								t.Fatalf("full results have no scrollable viewport: bounds=%v content=%v", viewport, scroll.Content)
							}
							if nsgotest.Target() == "windows" {
								// The native wheel emits small frame-by-frame steps; use the
								// scrollbar to reach the end of this full result set directly.
								screen.DragAt("id:file-search-results", core.Point{X: viewport.Size.Width - 6, Y: 6},
									core.Point{Y: viewport.Size.Height - 12})
							} else {
								screen.Scroll("id:file-search-results", scroll.Content.Height)
							}
							if mounted := len(screen.QueryMounted("id:file-search-hit")); mounted >= fileSearchMaxHits/2 {
								t.Fatalf("result list mounted %d of %d rows", mounted, fileSearchMaxHits)
							}
							lastText := screen.Find(fmt.Sprintf("id:file-search-hit >> text:%q", fmt.Sprint(50000+fileSearchMaxHits-1)))
							last := lastText.Parent
							bounds := last.Bounds()
							if bounds.Origin.Y < viewport.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
								t.Fatalf("last result is outside the inset viewport: row=%v viewport=%v", bounds, viewport)
							}
							for _, child := range last.Children {
								text := child.Bounds()
								if text.Origin.Y < bounds.Origin.Y-1 || text.Origin.Y+text.Size.Height > bounds.Origin.Y+bounds.Size.Height+1 {
									t.Fatalf("result text overlaps adjacent rows: text=%v row=%v", text, bounds)
								}
							}
						}
						if got := screen.Find("id:file-search-close").Bounds(); got != closeBefore {
							t.Fatalf("result scrolling moved the footer: before=%v after=%v", closeBefore, got)
						}
						if lang == "fr-FR" && scale == 2 && size.Width == 960 && full {
							shot(screen, "ui-audit/file-search-large-font")
						}
					})
				}
			}
		}
	}
}
