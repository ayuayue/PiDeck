//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestOutlineFitsShortWindow(t *testing.T) {
	for _, lang := range []string{"fr-FR", "ru-RU"} {
		for _, scale := range []float32{1, 2} {
			for _, size := range []core.Size{{Width: 960, Height: 640}, {Width: 760, Height: 520}} {
				for _, full := range []bool{false, true} {
					t.Run(fmt.Sprintf("%s/%.0fx/%.0fx%.0f/full=%t", lang, scale, size.Width, size.Height, full), func(t *testing.T) {
						previousLang := apptext.CurrentLanguage()
						apptext.SetLanguage(lang)
						t.Cleanup(func() { apptext.SetLanguage(previousLang) })
						var turns []turn
						if full {
							for i := range 128 {
								turns = append(turns, turn{ID: fmt.Sprintf("outline-turn-%d", i), Prompt: fmt.Sprintf("Question %03d %s", i, strings.Repeat("long prompt ", 12)), Start: time.Unix(1700000000+int64(i), 0)})
							}
						}
						screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
							cx.SetTheme(viewkit.Theme())
							s := &session{ID: "outline-layout", turns: core.NewSignalFunc(cx, turns, nil)}
							a := &app{cx: cx, langRev: core.NewSignal(cx, 0), outlineOpen: core.NewSignal(cx, true),
								activeID: core.NewSignal(cx, s.ID), byID: map[string]*session{s.ID: s}}
							return core.View{Style: ui.FillRest, Children: []core.Node{a.outlineDialog()}}
						}, nsgotest.Size(size.Width, size.Height), nsgotest.Environment(core.Environment{
							OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: lang}))
						frame := dialogInside(t, screen, "id:outline-dialog", size.Width, size.Height)
						if frame.Size.Height > size.Height-40+1 {
							t.Fatalf("outline ignores its window inset: dialog=%v window=%v", frame, size)
						}
						closeBefore := dialogInside(t, screen, "id:outline-close", size.Width, size.Height)
						if !full {
							screen.Find("text:" + apptext.T("这个会话还没有内容。"))
							return
						}
						if mounted := len(screen.QueryMounted("id:outline-row")); mounted >= len(turns)/2 {
							t.Fatalf("outline mounted %d of %d rows before scrolling", mounted, len(turns))
						}
						list := screen.Find("id:outline-list")
						viewport := list.Bounds()
						if nsgotest.Target() == "windows" {
							screen.DragAt("id:outline-list", core.Point{X: viewport.Size.Width - 6, Y: 6}, core.Point{Y: viewport.Size.Height - 12})
						} else {
							screen.Scroll("id:outline-list", list.Content.Height)
						}
						last := turns[len(turns)-1]
						label := screen.Find(fmt.Sprintf("id:outline-row >> text:%q", viewkit.FirstLine(last.Prompt, 90)))
						row := label.Parent.Bounds()
						if row.Origin.Y < viewport.Origin.Y-1 || row.Origin.Y+row.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || row.Origin.X+row.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 || label.Bounds().Size.Width <= 0 {
							t.Fatalf("the final outline row is not readable inside the inset viewport: row=%v viewport=%v label=%v", row, viewport, label.Bounds())
						}
						number := screen.Find(fmt.Sprintf("id:outline-row >> text:%q", fmt.Sprint(len(turns)))).Bounds()
						if number.Size.Height > viewkit.PanelLineHeight*core.Points(scale)+1 || paneControlsOverlap(number, label.Bounds()) {
							t.Fatalf("outline number wraps or overlaps its prompt: number=%v prompt=%v", number, label.Bounds())
						}
						if got := screen.Find("id:outline-close").Bounds(); got != closeBefore {
							t.Fatalf("outline scrolling moved the footer: before=%v after=%v", closeBefore, got)
						}
						if lang == "fr-FR" && scale == 2 && size.Width == 960 {
							shot(screen, "ui-audit/outline-large-font")
						}
					})
				}
			}
		}
	}
}
