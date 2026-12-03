//go:build !js && !android && !ios

package workbench

import (
	"runtime"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"

	"example.com/pideck/internal/apptext"
)

const (
	tailscaleDownloadURL = "https://tailscale.com/download"
	tailscaleSetupURL    = "https://tailscale.com/kb/1017/install"
)

func (a *app) remoteTailscaleCard(colors ui.Colors, st remoteView, addressRow core.Node) core.Node {
	ts := st.Tailscale
	label, note, tone := apptext.T("待检测"), apptext.T("检测这台电脑上的 Tailscale 安装和连接状态。"), colors.Faint
	var rows, actions []core.Node
	switch {
	case st.Detecting:
		label = apptext.T("检测中")
	case ts.State == tailscaleMissing:
		label = apptext.T("未安装")
		note = apptext.T("在这台电脑上安装 Tailscale，安装完成后点击「重新检测」。")
		actions = append(actions, ui.Button{
			Text: apptext.T("下载 Tailscale"), TestID: "remote-tailscale-install",
			Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
			OnPress: func() { a.cx.OpenURL(tailscaleDownloadURL, nil) },
		})
	case ts.State == tailscaleConnected:
		label, tone = apptext.T("已连接"), colors.Up
		note = apptext.T("让手机或另一台电脑也加入同一个 Tailscale 网络。在 PiDeck App 扫码或粘贴链接，也可以用浏览器打开链接。")
		if !st.Running {
			rows = append(rows, ui.Text(apptext.T("先在上方开启「允许手机连接」，再复制链接或扫码。"), 10.5, ui.Regular, colors.Muted))
		}
		rows = append(rows, addressRow)
	case ts.State != tailscaleUnchecked:
		tone = colors.Warn
		switch ts.State {
		case tailscaleNeedsApproval:
			label = apptext.T("等待设备审批")
			note = apptext.T("请让 Tailscale 网络管理员批准这台电脑，批准后点击「重新检测」。")
		case tailscaleStarting, tailscaleNoAddress:
			label = apptext.T("等待网络就绪")
			note = apptext.T("等待 Tailscale 分配虚拟地址后，点击「重新检测」。")
		default:
			label = apptext.T("已安装，未连接")
			switch ts.State {
			case tailscaleNeedsLogin:
				label = apptext.T("等待登录")
			case tailscaleUnavailable:
				label = apptext.T("无法读取状态")
			}
			note = apptext.T("打开电脑上的 Tailscale，登录并开启连接，再回到这里点击「重新检测」。")
			if runtime.GOOS == "linux" {
				note = apptext.T("确认 tailscaled 服务已启动，在终端运行 sudo tailscale up，完成登录后点击「重新检测」。")
			}
			actions = append(actions, ui.Button{
				Text: apptext.T("Tailscale 使用指南"), TestID: "remote-tailscale-guide",
				Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				OnPress: func() { a.cx.OpenURL(tailscaleSetupURL, nil) },
			})
		}
		if ts.Error != "" {
			rows = append(rows, core.Text{Content: ts.Error, MaxLines: 2, EllipsizeMode: core.EllipsizeTail,
				Style: core.Style{FontSize: 10.5, LineHeight: 15}, StyleFunc: ui.Colored(colors.Muted)})
		}
	}
	actions = append(actions, ui.Button{
		Text: apptext.T("重新检测"), TestID: "remote-tailscale-refresh",
		Variant: ui.ButtonGhost, Size: ui.SizeSmall,
		Busy: func() bool { return st.Detecting }, OnPress: func() { a.remote.refresh() },
	})
	rows = append(rows, core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 6},
		Children: actions})
	return remoteChannelCard(colors, lucide.Waypoints, "Tailscale", label, note, tone, rows...)
}
