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

func TestFeedbackFitsShortWindowAndKeepsDraft(t *testing.T) {
	for _, lang := range []string{"fr-FR", "ru-RU"} {
		for _, scale := range []float32{1, 2} {
			for _, size := range []core.Size{{Width: 960, Height: 640}, {Width: 760, Height: 520}} {
				for _, full := range []bool{false, true} {
					t.Run(fmt.Sprintf("%s/%.0fx/%.0fx%.0f/full=%t", lang, scale, size.Width, size.Height, full), func(t *testing.T) {
						previousLang := apptext.CurrentLanguage()
						apptext.SetLanguage(lang)
						t.Cleanup(func() { apptext.SetLanguage(previousLang) })
						report := ""
						if full {
							report = strings.Repeat("Diagnostic detail\n", 60) + "End of report"
						}
						var a *app
						screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
							cx.SetTheme(viewkit.Theme())
							a = &app{cx: cx, langRev: core.NewSignal(cx, 0), feedbackOpen: core.NewSignal(cx, true),
								feedbackText: core.NewSignal(cx, ""), feedbackReport: core.NewSignal(cx, report),
								diagnosticsExporting: core.NewSignal(cx, false)}
							return core.View{Style: ui.FillRest, Children: []core.Node{a.feedbackDialog()}}
						}, nsgotest.Size(size.Width, size.Height), nsgotest.Environment(core.Environment{
							OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: lang}))
						frame := dialogInside(t, screen, "id:feedback-dialog", size.Width, size.Height)
						if frame.Size.Height > size.Height-40+1 {
							t.Fatalf("feedback ignores the window inset: dialog=%v window=%v", frame, size)
						}
						dialogInside(t, screen, "id:feedback-close", size.Width, size.Height)
						dialogInside(t, screen, "id:feedback-issue", size.Width, size.Height)
						screen.Type("id:feedback-text", "partial description")
						input := screen.Find("id:feedback-text")
						inputID := input.ID
						if input.Input.Content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
							t.Fatalf("feedback input clips a scaled text line: content=%v scale=%v", input.Input.Content, scale)
						}
						onNativeUI(t, screen, a, func() { a.feedbackReport.Set(report + "\nRefreshed") })
						input = screen.Find("id:feedback-text")
						if input.ID != inputID || input.Text != "partial description" || !input.Focused {
							t.Fatal("report refresh replaced the description input or lost its draft")
						}
						closeBefore := screen.Find("id:feedback-close").Bounds()
						if lang == "fr-FR" && scale == 2 && size.Width == 960 && full {
							shot(screen, "ui-audit/feedback-large-font")
						}
						body := screen.Find("id:feedback-body")
						viewport := body.Bounds()
						if viewport.Size.Height <= 0 {
							t.Fatalf("feedback body has no viewport: %v", viewport)
						}
						for _, id := range []string{"feedback-refresh", "feedback-copy", "feedback-bundle"} {
							screen.ScrollIntoView("id:" + id)
							button := screen.Find("id:" + id).Bounds()
							if button.Origin.Y < viewport.Origin.Y-1 || button.Origin.Y+button.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || button.Origin.X+button.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
								t.Fatalf("%s is outside the inset body: button=%v body=%v", id, button, viewport)
							}
						}
						if full {
							screen.ScrollIntoView("id:feedback-report")
							reportView := screen.Find("id:feedback-report")
							screen.Scroll("id:feedback-report", reportView.Content.Height)
							text := screen.Find("id:feedback-report-text").Bounds()
							bottom := text.Origin.Y + text.Size.Height
							// Bring the report's final line into view independently of the
							// explanatory text that follows its nested scroll viewport.
							body = screen.Find("id:feedback-body")
							to := max(0, min(body.Content.Height-viewport.Size.Height,
								body.Offset.Y+bottom-viewport.Origin.Y-viewport.Size.Height))
							if delta := to - body.Offset.Y; delta < -1 || delta > 1 {
								screen.Scroll("id:feedback-body", delta)
							}
							text = screen.Find("id:feedback-report-text").Bounds()
							bottom = text.Origin.Y + text.Size.Height
							if bottom > viewport.Origin.Y+viewport.Size.Height+1 || bottom < viewport.Origin.Y+viewkit.PanelLineHeight*core.Points(scale) {
								t.Fatalf("the report's final line is outside the body: text=%v body=%v", text, viewport)
							}
						}
						if got := screen.Find("id:feedback-close").Bounds(); got != closeBefore {
							t.Fatalf("feedback scrolling moved its footer: before=%v after=%v", closeBefore, got)
						}
						if lang == "fr-FR" && scale == 2 && size.Width == 960 && full {
							shot(screen, "ui-audit/feedback-report-scrolled")
						}
					})
				}
			}
		}
	}
}
