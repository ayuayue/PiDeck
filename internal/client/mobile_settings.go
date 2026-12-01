package client

import (
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// settingsSheet is the phone's settings: what it is connected to, the
// language, the look, and the way out.
func (a *mobileApp) settingsSheet() core.Node {
	return ui.Dialog{
		Open:         func() bool { return a.settingsOpen.Get() },
		OnOpenChange: func(open bool, _ base.Reason) { a.settingsOpen.Set(open) },
		Title:        apptext.T("设置"),
		TestID:       "mobile-settings-sheet",
		Style:        core.Style{Width: core.Pct(100), MaxWidth: core.Pt(520)},
		Children: []core.Node{core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			field := func(label, value string) core.Node {
				return core.View{Style: core.Style{Gap: 1}, Children: []core.Node{
					ui.Text(label, 10.5, ui.Medium, colors.Faint),
					core.Text{Content: value, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
						Style: core.Style{FontFamily: viewkit.MonoFont(), FontSize: 11.5}, StyleFunc: ui.Colored(colors.Text)},
				}}
			}
			version := a.desktopVersion.Get()
			if version == "" {
				version = "—"
			}
			return core.Scroll{TestID: "mobile-settings-scroll", Style: core.Style{FlexShrink: 1, MinHeight: core.Pt(0)},
				Children: []core.Node{core.View{Style: core.Style{Gap: 14, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: []core.Node{
					core.View{Style: core.Style{Gap: 7}, Children: []core.Node{
						ui.Text(apptext.T("连接"), 11, ui.Medium, colors.Faint),
						core.View{StyleFunc: func() core.Style {
							return core.Style{Gap: 7, Padding: core.All(11), CornerRadius: 10, Background: colors.Inset()}
						}, Children: []core.Node{
							field(apptext.T("电脑"), a.server.Get()),
							field(apptext.T("版本"), apptext.T("%s · 手机端 %s", version, mobileAppVersion())),
						}},
					}},
					a.appAccessSection(cx, webMode()),
					core.View{Style: core.Style{Gap: 7}, Children: []core.Node{
						ui.Text(apptext.T("语言"), 11, ui.Medium, colors.Faint),
						a.choiceRow(apptext.SupportedLanguages, apptext.LanguageName,
							func() string { return a.language.Get() },
							func(code string) { a.chooseLanguage(code) }, "mobile-lang"),
					}},
					core.View{Style: core.Style{Gap: 7}, Children: []core.Node{
						ui.Text(apptext.T("外观"), 11, ui.Medium, colors.Faint),
						a.choiceRow([]string{appearanceSystem, appearanceLight, appearanceDark}, appearanceName,
							func() string { return a.appearance.Get() },
							func(code string) { a.chooseAppearance(code) }, "mobile-look"),
					}},
					core.View{Style: core.Style{Gap: 7}, Children: []core.Node{
						ui.Text(apptext.T("提示音"), 11, ui.Medium, colors.Faint),
						core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 10}, Children: []core.Node{
							core.Text{ContentFunc: func() string {
								if a.soundOn.Get() {
									return apptext.T("一轮结束或等你确认时，手机会响一声。")
								}
								return apptext.T("关闭时不出声。")
							}, MaxLines: 2, Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 11.5, LineHeight: 17},
								StyleFunc: ui.Colored(colors.Muted)},
							ui.Switch{Checked: func() bool { return a.soundOn.Get() }, Label: apptext.T("提示音"),
								TestID: "mobile-sound", OnChange: a.setSoundOn},
						}},
						core.Show{When: func() bool { return a.soundOn.Get() }, Then: func(*core.Scope) core.Node {
							return a.choiceRow(phoneSoundChoices(), phoneSoundName,
								func() string { return a.soundName.Get() }, a.setSoundName, "mobile-sound-name")
						}},
					}},
					core.View{Style: core.Style{Gap: 2, Margin: core.Edges{Top: 2}}, Children: []core.Node{
						a.notificationSettings(colors),
						a.sheetRow(lucide.RefreshCw, apptext.T("刷新"), colors.Text, func() {
							a.settingsOpen.Set(false)
							a.refreshStateNow()
						}, "mobile-settings-refresh"),
						a.sheetRow(lucide.Unplug, apptext.T("断开连接"), colors.Danger, func() {
							a.settingsOpen.Set(false)
							a.disconnect()
						}, "mobile-disconnect"),
					}},
				}}}}
		})},
	}
}
