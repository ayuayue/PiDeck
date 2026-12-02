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

func TestAuthFlowLongContentFitsShortWindow(t *testing.T) {
	for _, lang := range []string{"fr-FR", "ru-RU"} {
		for _, scale := range []float32{1, 2} {
			for _, size := range []core.Size{{Width: 960, Height: 640}, {Width: 760, Height: 520}} {
				for _, phase := range []string{"failed", "manual", "select"} {
					t.Run(fmt.Sprintf("%s/%.0fx/%.0fx%.0f/%s", lang, scale, size.Width, size.Height, phase), func(t *testing.T) {
						previousLang := apptext.CurrentLanguage()
						apptext.SetLanguage(lang)
						t.Cleanup(func() { apptext.SetLanguage(previousLang) })
						var a *app
						view := authFlowView{Open: true, Phase: "running", Provider: "layout-provider",
							Message: strings.Repeat("Long provider instructions and diagnostic details.\n", 40)}
						switch phase {
						case "failed":
							view.Phase = "failed"
						case "manual":
							view.Prompt = &authPrompt{Kind: "text", Message: "Enter the authorization code"}
						case "select":
							view.Prompt = &authPrompt{Kind: "select", Message: "Select an authorization option"}
							for i := 0; i < 20; i++ {
								view.Prompt.Options = append(view.Prompt.Options, authPromptOption{
									ID: fmt.Sprintf("choice-%d", i), Label: fmt.Sprintf("Authorization choice %d", i),
									Description: "Additional provider instructions for this option."})
							}
						}
						screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
							cx.SetTheme(viewkit.Theme())
							a = &app{cx: cx, authUI: newAuthUIState(cx),
								authMethods: core.NewSignalFunc(cx, []piAuthProvider{}, nil)}
							a.authUI.Flow.Set(view)
							return core.View{Style: ui.FillRest, Children: []core.Node{a.authFlowDialog()}}
						}, nsgotest.Size(size.Width, size.Height), nsgotest.Environment(core.Environment{
							OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: lang}))
						dialogInside(t, screen, "id:auth-flow-dialog", size.Width, size.Height)
						closeBefore := dialogInside(t, screen, "id:auth-flow-close", size.Width, size.Height)
						if phase == "failed" {
							dialogInside(t, screen, "id:auth-flow-retry", size.Width, size.Height)
						}
						scroll := screen.Find("id:auth-flow-scroll")
						viewport := scroll.Bounds()
						if viewport.Size.Height <= 0 || scroll.Content.Height <= viewport.Size.Height+1 {
							t.Fatalf("long authorization content has no scrollable viewport: bounds=%v content=%v", viewport, scroll.Content)
						}
						screen.Scroll("id:auth-flow-scroll", scroll.Content.Height)
						if got := screen.Find("id:auth-flow-close").Bounds(); got != closeBefore {
							t.Fatalf("scrolling moved authorization footer: before=%v after=%v", closeBefore, got)
						}
						if phase == "select" {
							last := dialogInside(t, screen, "id:auth-flow-option-choice-19", size.Width, size.Height)
							if last.Origin.Y+last.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
								t.Fatalf("last authorization option is below the viewport: option=%v viewport=%v", last, viewport)
							}
						}
						if phase == "manual" {
							dialogInside(t, screen, "id:auth-flow-answer", size.Width, size.Height)
							dialogInside(t, screen, "id:auth-flow-submit", size.Width, size.Height)
							screen.Type("id:auth-flow-answer", "partial-code")
							before := screen.Find("id:auth-flow-answer").ID
							if input := screen.Find("id:auth-flow-answer"); input.Input.Content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
								t.Fatalf("authorization input clips a scaled text line: content=%v scale=%v", input.Input.Content, scale)
							}
							onNativeUI(t, screen, a, func() {
								a.authUI.Flow.Update(func(current authFlowView) authFlowView {
									current.Message += "Waiting for authorization.\n"
									return current
								})
							})
							input := screen.Find("id:auth-flow-answer")
							if input.ID != before || input.Text != "partial-code" || !input.Focused {
								t.Fatalf("authorization progress replaced the input: before=%v after=%v text=%q focused=%v", before, input.ID, input.Text, input.Focused)
							}
							if size.Width == 960 {
								if lang == "fr-FR" && scale == 2 {
									shot(screen, "ui-audit/auth-flow-long-content")
								}
								screen.Resize(760, 520)
								dialogInside(t, screen, "id:auth-flow-dialog", 760, 520)
								dialogInside(t, screen, "id:auth-flow-close", 760, 520)
								screen.Scroll("id:auth-flow-scroll", screen.Find("id:auth-flow-scroll").Content.Height)
								input = screen.Find("id:auth-flow-answer")
								if input.ID != before || input.Text != "partial-code" || !input.Focused {
									t.Fatal("resizing the authorization dialog replaced its input")
								}
							}
						}
						if lang == "fr-FR" && scale == 2 && size.Width == 960 && phase == "manual" {
							shot(screen, "ui-audit/auth-flow-long-content-resized")
						}
					})
				}
			}
		}
	}
}
