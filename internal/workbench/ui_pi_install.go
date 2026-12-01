//go:build !js && !android && !ios

package workbench

import (
	"runtime"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) piInstallControls(id string, startChat bool, secondary core.Node) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		state := a.piInstall.Get()
		if !state.running() && !a.env.Get().needsPi() {
			return nil
		}
		colors := ui.ColorsOf(cx)
		_, supported := piNodeDistributions[runtime.GOOS+"/"+runtime.GOARCH]
		var detail core.Node
		var button core.Node
		help := secondary
		if supported && a.st != nil {
			if help == nil {
				help = a.piInstallHelp()
			}
			detail = ui.Text(apptext.T("Pi 和 Node.js 会安装到 PiDeck 数据目录。"), viewkit.PanelCaptionSize, ui.Regular, colors.Muted)
			label, icon := apptext.T("安装 Pi"), lucide.Download
			if state.running() {
				label, icon = state.Stage, lucide.LoaderCircle
			} else if state.Error != "" {
				label = apptext.T("重试安装 Pi")
			}
			button = ui.Button{Text: label, Icon: icon, TestID: id, Variant: ui.ButtonPrimary, Size: ui.SizeSmall,
				Disabled: func() bool { return state.running() || a.piUpdate.Get().Updating },
				OnPress:  func() { a.installPiRuntime(startChat) }}
		} else {
			detail = ui.Text(apptext.T("此平台请手动安装 Pi。"), viewkit.PanelCaptionSize, ui.Regular, colors.Muted)
			button = a.piInstallHelp()
		}
		children := []core.Node{detail, core.View{
			Style:    core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 6},
			Children: []core.Node{button, help},
		}}
		if state.Error != "" {
			children = append(children, core.Text{TestID: id + "-error", Content: apptext.T("Pi 安装失败：%s", state.Error),
				Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: 18}, StyleFunc: ui.Colored(colors.Danger)})
		}
		return core.View{Style: core.Style{Gap: 8, MinWidth: core.Pt(0)}, Children: children}
	})
}

func (a *app) piInstallHelp() core.Node {
	return ui.Button{Text: apptext.T("安装说明"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
		OnPress: func() { a.cx.OpenURL("https://pi.dev/", nil) }}
}

func (a *app) useExistingPi() core.Node {
	return ui.Button{Text: apptext.T("使用已有 Pi"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
		OnPress: func() {
			a.openPane(paneSettings)
			a.openSettingsSection("env")
		}}
}
