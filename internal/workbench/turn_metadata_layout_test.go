//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestReplyMetadataFitsNarrowRow(t *testing.T) {
	for _, scale := range []float32{1, 2} {
		for _, width := range []int{160, 240, 420} {
			for _, backend := range []string{"pi", "acp"} {
				for _, model := range []string{"", "provider/" + strings.Repeat("very-long-model-", 12)} {
					t.Run(fmt.Sprintf("%gx/%d/%s/model=%t", scale, width, backend, model != ""), func(t *testing.T) {
						start := time.Unix(1700000000, 0)
						tt := turn{ID: "reply", Status: chat.Completed, Model: model, Start: start,
							End: start.Add(37*time.Hour + 24*time.Minute)}
						screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
							cx.SetTheme(viewkit.Theme())
							a := &app{cx: cx, chatFont: core.NewSignal(cx, float64(16))}
							style := ui.FillRest
							style.AlignItems, style.JustifyContent = core.AlignCenter, core.JustifyCenter
							return core.View{Style: style, Children: []core.Node{
								core.View{TestID: "reply-meta-slot", Style: core.Style{Width: core.Pt(core.Points(width)),
									Padding: core.Edges{Right: viewkit.PanelInset}}, Children: []core.Node{
									a.turnMeta(&session{backend: backend}, func() turn { return tt }, func() time.Time { return tt.End }),
								}},
							}}
						}, nsgotest.Size(960, 640), nsgotest.Environment(core.Environment{
							OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: "fr-FR",
						}))
						slot := screen.Find("id:reply-meta-slot").Bounds()
						check := func(selector string) core.Bounds {
							t.Helper()
							b := screen.Find(selector).Bounds()
							if b.Size.Width <= 0 || b.Size.Height <= 0 || b.Origin.X < slot.Origin.X-1 ||
								b.Origin.X+b.Size.Width > slot.Origin.X+slot.Size.Width-viewkit.PanelInset+1 ||
								b.Origin.Y < slot.Origin.Y-1 || b.Origin.Y+b.Size.Height > slot.Origin.Y+slot.Size.Height+1 ||
								b.Size.Height > 18*core.Points(scale)+1 {
								t.Fatalf("reply metadata is clipped or wraps inside a field: %s=%v slot=%v scale=%v", selector, b, slot, scale)
							}
							return b
						}
						elapsed := check("id:turn-elapsed")
						if backend == "pi" && model != "" {
							label := check("id:turn-model")
							if label.Size.Width < 24 || paneControlsOverlap(elapsed, label) {
								t.Fatalf("model and duration compete for space: model=%v elapsed=%v", label, elapsed)
							}
						} else if screen.Exists("id:turn-model") {
							t.Fatal("an empty or unsupported reply model was displayed")
						}
						if scale == 2 && width == 240 && backend == "pi" && model != "" {
							shot(screen, "ui-audit/reply-metadata-narrow")
							screen.Hover("id:turn-model")
							screen.Advance(600 * time.Millisecond)
							screen.WaitUntil(5*time.Second, func() bool {
								visible := 0
								for _, surface := range screen.Surfaces() {
									for _, view := range surface.QueryMounted(fmt.Sprintf("text:%q", model)) {
										if bounds := view.Bounds(); bounds.Size.Width > 0 && bounds.Size.Height > 0 {
											visible++
										}
									}
								}
								return visible == 2
							})
							shot(screen, "ui-audit/reply-model-full-name")
							if nsgotest.Target() != "" {
								for _, surface := range screen.Surfaces() {
									if !surface.Exists("id:turn-model") && len(surface.QueryMounted(fmt.Sprintf("text:%q", model))) > 0 {
										surface.Screenshot("ui-audit/reply-model-full-name")
									}
								}
							}
						}
					})
				}
			}
		}
	}
}
