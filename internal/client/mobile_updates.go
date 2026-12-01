package client

import (
	"example.com/pideck/internal/appinfo"
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/updater"
)

func mobileAppVersion() string {
	if version := core.App().Version; version != "" {
		return version
	}
	return appinfo.Version
}

// appAccessSection is also on the connection page: checking an installed
// app or downloading one must not require a working desktop connection.
func (a *mobileApp) appAccessSection(cx *core.Scope, browser bool) core.Node {
	if browser {
		return a.mobileDownloadSection(cx)
	}
	colors := ui.ColorsOf(cx)
	state := func() updater.State { return updater.Status(cx) }
	canCheck := func() bool {
		switch state().Capability.Managed {
		case updater.ManagedSelf, updater.ManagedPage, updater.ManagedStore:
			return true
		}
		return false
	}
	active := func() bool { return state().Phase != updater.PhaseIdle }
	return core.View{TestID: "mobile-update-section", Style: core.Style{Gap: 7}, Children: []core.Node{
		core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
			core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
				ui.Text(apptext.T("应用更新"), 12, ui.Semibold, colors.Text),
				ui.Text(apptext.T("当前版本：%s", mobileAppVersion()), 11, ui.Regular, colors.Muted),
			}},
			viewkit.WrappingButton(ui.Button{Text: apptext.T("检查更新"), Icon: lucide.RefreshCw, Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
				TestID: "mobile-check-updates", Disabled: func() bool { return !canCheck() || active() },
				OnPress: func() {
					if canCheck() && !active() {
						updater.Check(cx)
					}
				}}),
		}},
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
			core.Show{When: func() bool {
				s := state()
				return (s.Phase == updater.PhaseDownloading && s.Total <= 0) || s.Phase == updater.PhaseInstalling
			}, Then: func(*core.Scope) core.Node {
				return viewkit.ActivityIndicator(viewkit.PanelDetailIconSize, func() string { return mobileUpdateHint(state()) }, "mobile-update-activity", nil)
			}},
			core.Text{ContentFunc: func() string { return mobileUpdateHint(state()) }, TestID: "mobile-update-status",
				Style: core.Style{FontSize: 11, LineHeight: 16, MinWidth: core.Pt(0), FlexShrink: 1}, StyleFunc: ui.Colored(colors.Muted)},
		}},
		core.Show{When: func() bool { s := state(); return s.Phase == updater.PhaseDownloading && s.Total > 0 },
			Then: func(*core.Scope) core.Node {
				return ui.Progress{Value: func() float32 { return float32(state().Fraction() * 100) }, Label: apptext.T("正在下载更新…"), TestID: "mobile-update-progress"}
			}},
		core.Show{When: func() bool { return !state().LastCheck.IsZero() }, Then: func(*core.Scope) core.Node {
			return core.Text{ContentFunc: func() string {
				return apptext.T("上次检查：%s", state().LastCheck.Local().Format("2006-01-02 15:04"))
			}, Style: core.Style{FontSize: 10.5}, StyleFunc: ui.Colored(colors.Faint)}
		}},
	}}
}

func mobileUpdateHint(s updater.State) string {
	switch s.Phase {
	case updater.PhaseDownloading:
		if s.Total > 0 {
			return apptext.T("正在下载更新：%d%%", int(s.Fraction()*100))
		}
		return apptext.T("正在下载更新…")
	case updater.PhaseInstalling:
		return apptext.T("已开始安装更新，请完成系统安装提示。")
	}
	switch s.Capability.Managed {
	case updater.ManagedDevelopment:
		return apptext.T("开发预览版不检查更新，请安装正式版。")
	case updater.ManagedStore:
		return apptext.T("更新由应用商店管理，可检查可用更新。")
	case updater.ManagedSelf, updater.ManagedPage:
		if s.Available != "" {
			return apptext.T("发现新版本：%s", s.Available)
		}
		if s.AutomaticChecks {
			return apptext.T("已启用自动检查，也可手动检查更新。")
		}
		return apptext.T("可手动检查新版本，确认后开始更新。")
	default:
		return apptext.T("当前安装来源不支持应用内更新，请从原安装渠道获取新版本。")
	}
}
