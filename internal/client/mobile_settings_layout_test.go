package client

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileSettingsActionsStayReachable(t *testing.T) {
	for _, lang := range []string{"fr-FR", "ru-RU"} {
		for _, scale := range []float32{1, 2} {
			for _, size := range []core.Size{{Width: 320, Height: 568}, {Width: 568, Height: 320}} {
				t.Run(fmt.Sprintf("%s/%gx/%gx%g", lang, scale, size.Width, size.Height), func(t *testing.T) {
					t.Setenv("PIDECK_V2_HOME", t.TempDir())
					t.Setenv("PIDECK_V2_LANG", lang)
					var a *mobileApp
					screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
						cx.SetTheme(viewkit.Theme())
						a = newMobileApp(cx)
						a.server.Set("https://example.invalid/a/long/desktop/address")
						a.desktopVersion.Set("2026.12.02-long-desktop-version")
						a.soundOn.Set(true)
						a.settingsOpen.Set(true)
						return a.settingsSheet()
					}, nsgotest.Size(size.Width, size.Height), nsgotest.Environment(core.Environment{
						Idiom: core.IdiomPhone, FontScale: scale, ReduceMotion: true, Locale: lang,
					}))
					if len(screen.QueryMounted("id:mobile-settings-scroll")) == 0 {
						t.Fatalf("settings has no way to reveal its last action: disconnect=%v window=%v",
							screen.QueryMounted("id:mobile-disconnect")[0].WindowFrame(), size)
					}
					viewport := screen.Find("id:mobile-settings-scroll").WindowFrame()
					if viewport.Size.Height <= 0 || viewport.Origin.Y < 0 || viewport.Origin.Y+viewport.Size.Height > size.Height+0.5 {
						t.Fatalf("settings viewport escapes its window: viewport=%v window=%v", viewport, size)
					}
					for _, id := range []string{"mobile-lang", "mobile-look", "mobile-sound-name", "mobile-check-updates"} {
						for _, control := range screen.QueryMounted("id:" + id) {
							b := control.WindowFrame()
							if b.Size.Width <= 0 || b.Origin.X < viewport.Origin.X-0.5 || b.Origin.X+b.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+0.5 {
								t.Errorf("%s escapes the inset settings width: control=%v viewport=%v", id, b, viewport)
							}
							if nsgotest.Target() == "" && (b.Size.Width < 43.5 || b.Size.Height < 43.5) {
								t.Errorf("%s loses its phone touch target: %v", id, b)
							}
							var checkText func(*nsgotest.View)
							checkText = func(v *nsgotest.View) {
								if v.Text != "" {
									text := v.WindowFrame()
									if text.Origin.X < b.Origin.X-0.5 || text.Origin.X+text.Size.Width > b.Origin.X+b.Size.Width+0.5 ||
										text.Origin.Y < b.Origin.Y-0.5 || text.Origin.Y+text.Size.Height > b.Origin.Y+b.Size.Height+0.5 {
										t.Errorf("%s clips its label: text=%v control=%v", id, text, b)
									}
								}
								for _, child := range v.Children {
									checkText(child)
								}
							}
							checkText(control)
						}
					}
					screen.ScrollIntoView("id:mobile-disconnect")
					action := screen.Find("id:mobile-disconnect").WindowFrame()
					if action.Origin.Y < viewport.Origin.Y-0.5 || action.Origin.Y+action.Size.Height > viewport.Origin.Y+viewport.Size.Height+0.5 ||
						action.Origin.X+action.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+0.5 {
						t.Fatalf("disconnect cannot be reached inside settings: action=%v viewport=%v", action, viewport)
					}
					if nsgotest.Target() != "" && lang == "fr-FR" && scale == 2 && size.Width == 320 {
						screen.Screenshot("ui-audit/mobile-settings-large-font")
					}
					screen.Press("id:mobile-disconnect")
					screen.WaitUntil(5*time.Second, func() bool { return !a.settingsOpen.GetUntracked() })
				})
			}
		}
	}
}
