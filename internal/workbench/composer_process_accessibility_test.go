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
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestComposerActionStateContrast(t *testing.T) {
	for _, spec := range builtinThemes() {
		defaults := viewkit.Theme()
		for _, mode := range []struct {
			name  string
			base  core.Palette
			roles map[string]string
		}{{"light", defaults.Light, spec.Light}, {"dark", defaults.Dark, spec.Dark}} {
			t.Run(spec.ID+"/"+mode.name, func(t *testing.T) {
				palette := mode.base
				for role, value := range mode.roles {
					c, err := core.ParseColor(value)
					if err != nil {
						t.Fatal(err)
					}
					palette.SetColor(role, c)
				}
				var disabled *core.Signal[bool]
				screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
					cx.SetTheme(&core.Theme{Light: palette, Dark: palette})
					disabled = core.NewSignal(cx, false)
					return core.View{Style: core.Style{Background: palette.Surface, Gap: 8}, Children: []core.Node{
						composerPill(cx, "send", "Send", disabled.Get, ui.ButtonPrimary, func() {}),
						composerPill(cx, "stop", "Stop", disabled.Get, ui.ButtonDanger, func() {}),
					}}
				}, nsgotest.Idiom(core.IdiomDesktop))
				for _, id := range []string{"send", "stop"} {
					check := func(state string) {
						button := screen.Find("id:" + id)
						text := screen.Find("id:" + id + " >> text:" + strings.ToUpper(id[:1]) + id[1:])
						if button.Style.Opacity != 1 {
							t.Errorf("%s %s opacity=%v, want opaque label", id, state, button.Style.Opacity)
						}
						fill := button.Style.Background
						_, _, _, alpha := fill.Components()
						fill = ui.Mix(palette.Surface, fill, float32(alpha))
						if got := themeContrast(text.TextStyle.Color, fill); got < 4.5 {
							t.Errorf("%s %s contrast=%.2f, want >=4.5", id, state, got)
						}
					}
					check("rest")
					screen.Hover("id:" + id)
					check("hover")
					screen.PressDown("id:" + id)
					check("pressed")
					screen.PressUp("id:" + id)
					screen.HoverOut()
				}
				screen.Post(func() { disabled.Set(true) })
				screen.Settle()
				for _, id := range []string{"send", "stop"} {
					if screen.Enabled("id:" + id) {
						t.Fatalf("disabled %s remains actionable", id)
					}
				}
			})
		}
	}
}

func TestProcessHeaderReadingScale(t *testing.T) {
	for _, lang := range []string{"zh-CN", "fr-FR"} {
		for _, font := range []float64{14, 16, 20} {
			t.Run(fmt.Sprintf("%s/%.0f", lang, font), func(t *testing.T) {
				t.Setenv("PIDECK_V2_HOME", t.TempDir())
				previous := apptext.CurrentLanguage()
				apptext.SetLanguage(lang)
				t.Cleanup(func() { apptext.SetLanguage(previous) })
				var a *app
				screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
					cx.SetTheme(viewkit.Theme())
					a = &app{cx: cx, chatFont: core.NewSignal(cx, font), chatLine: core.NewSignal(cx, 1.6)}
					s := &session{uiSeq: core.NewSignal(cx, 0)}
					tr := turn{ID: "turn", Status: chat.Running, Steps: []turnStep{{ID: "step", Start: time.Now(), Tools: []toolRun{{CallID: "call", Action: "读取", Detail: strings.Repeat("long-file-name-", 8), Status: chat.Running}}}}}
					node := processNodes([]processItem{blockItem("step", 0)})[0]
					// Keep the group folded so the regression measures the header independently.
					s.toggleProc("/"+node.id, true)
					return core.View{Style: core.Style{Width: core.Pt(280)}, Children: []core.Node{a.processGroup(s, func() turn { return tr }, func() processNode { return node }, func() bool { return true })}}
				}, nsgotest.Size(320, 360), nsgotest.Idiom(core.IdiomDesktop))
				header := screen.Find("id:process-g:step/p0")
				texts := screen.Query("id:process-g:step/p0 >> role:text")
				if len(texts) != 2 {
					t.Fatalf("header text nodes=%d, want title and activity", len(texts))
				}
				for i, v := range texts {
					want := a.readingRowFont()
					if i == 1 {
						want = a.readingDetailFont()
					}
					if v.TextStyle.Font.Size != want {
						t.Errorf("text %d font=%v, want %v", i, v.TextStyle.Font.Size, want)
					}
					if v.Frame.Origin.X < header.Frame.Origin.X || v.Frame.Origin.X+v.Frame.Size.Width > header.Frame.Origin.X+header.Frame.Size.Width+1 {
						t.Errorf("text %d overflows narrow header: %+v within %+v", i, v.Frame, header.Frame)
					}
					if v.Frame.Size.Height > header.Frame.Size.Height {
						t.Errorf("text %d height=%v exceeds header=%v", i, v.Frame.Size.Height, header.Frame.Size.Height)
					}
				}
				if font == 20 {
					shot(screen, "ui-audit/process-header-"+lang)
				}
			})
		}
	}
}
