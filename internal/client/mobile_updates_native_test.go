package client

import (
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestNativeMobileDownloadAndUpdateScreens(t *testing.T) {
	if nsgotest.Target() == "" {
		t.Skip("native mobile-width screenshot fixture")
	}
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	var a *mobileApp
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		colors := ui.ColorsOf(cx)
		return core.View{Style: ui.FillRest, StyleFunc: func() core.Style {
			return core.Style{Background: colors.Background(), FontFamily: cx.Theme().Sans}
		}, Children: []core.Node{
			core.Scroll{Style: ui.FillRest, Children: []core.Node{
				core.View{Style: core.Style{Padding: core.All(24), Gap: 24}, Children: []core.Node{
					a.appAccessSection(cx, true),
					a.appAccessSection(cx, false),
				}},
			}},
		}}
	}, nsgotest.Size(390, 800))
	screen.WaitFor("id:mobile-download-android", 5*time.Second)
	shot(screen, "mobile-updates/access-narrow-light")
	screen.Press("id:mobile-download-qr")
	screen.WaitFor("id:mobile-download-qr-image", 5*time.Second)
	shot(screen, "mobile-updates/qr-narrow-light")
	screen.Post(func() { a.chooseAppearance(appearanceDark) })
	screen.Settle()
	shot(screen, "mobile-updates/access-narrow-dark")
}

func TestNativeMobileConnectionUpdateScreens(t *testing.T) {
	if nsgotest.Target() == "" {
		t.Skip("native connection and settings fixture")
	}
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	var a *mobileApp
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		return a.view()
	}, nsgotest.Size(390, 800))
	screen.WaitFor("id:mobile-check-updates", 5*time.Second)
	shot(screen, "mobile-updates/connect-narrow")
	screen.Post(func() { a.openSettings() })
	screen.WaitFor("id:mobile-settings-sheet >> id:mobile-check-updates", 5*time.Second)
	shot(screen, "mobile-updates/settings-narrow")
}
