//go:build !js && !android && !ios

package workbench

import (
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"

	"example.com/pideck/internal/apptext"
)

const tailcatInstallURL = "https://github.com/tailscale/tailcat/blob/main/INSTALL.md"

func (a *app) remoteTailcatSetup(remoteRunning bool) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		h := a.remote
		state := h.tailcat.view.Get()
		action := func(label, id string, onPress func()) ui.Button {
			return ui.Button{Text: label, TestID: "remote-tailcat-" + id, OnPress: onPress,
				Variant: ui.ButtonSecondary, Size: ui.SizeSmall}
		}
		install := action(apptext.T("安装说明"), "install", func() { a.cx.OpenURL(tailcatInstallURL, nil) })
		check := action(apptext.T("重新检测"), "check", h.detectTailcat)
		var note string
		var actions []core.Node
		switch {
		case state.checking:
			note = apptext.T("正在检测 Tailcat…")
		case !state.checked:
			note = apptext.T("检测这台电脑上的 Tailcat。")
			actions = []core.Node{check}
		case state.path == "":
			note = apptext.T("未检测到 Tailcat。按官方说明安装后，返回这里重新检测。")
			actions = []core.Node{install, check}
		case state.checkFailed:
			note = apptext.T("找到 Tailcat，但无法运行。请检查安装后重试。")
			actions = []core.Node{install, check}
		case state.phase == tailcatStarting:
			note = apptext.T("正在启动 Tailcat 隧道…")
			actions = []core.Node{action(apptext.T("停止"), "stop", h.stopTailcat)}
		case state.phase == tailcatStopping:
			note = apptext.T("正在停止 Tailcat 隧道…")
		case state.phase == tailcatListening:
			note = apptext.T("在访问设备上安装 Tailcat 并运行连接命令，保持终端开启，再用同一设备的浏览器打开链接。")
			actions = []core.Node{
				action(apptext.T("复制连接命令"), "command", func() {
					if live := h.tailcat.view.GetUntracked(); live.phase == tailcatListening {
						a.cx.SetClipboard(tailcatForwardCommand(live.address, live.port))
						a.toast(ui.ToastSuccess, "已复制", "")
					}
				}),
				action(apptext.T("复制浏览器链接"), "link", func() {
					if h.tailcat.view.GetUntracked().phase == tailcatListening {
						a.cx.SetClipboard(remoteLink("127.0.0.1", tailcatClientPort, h.currentToken()))
						a.toast(ui.ToastSuccess, "已复制", "")
					}
				}),
				action(apptext.T("停止"), "stop", h.stopTailcat),
			}
		default:
			note = apptext.T("已安装 Tailcat，可以为 PiDeck 远程服务启动隧道。")
			switch {
			case !remoteRunning:
				note = apptext.T("已安装 Tailcat。先在上方开启「允许手机连接」，再启动隧道。")
			case state.timedOut:
				note = apptext.T("Tailcat 启动超时。请检查网络后重试。")
			case state.failed:
				note = apptext.T("Tailcat 隧道已退出。请检查网络或更新 Tailcat 后重试。")
			}
			start := action(apptext.T("启动隧道"), "start", h.startTailcat)
			start.Disabled = func() bool { return !remoteRunning }
			actions = []core.Node{start, check}
		}
		rows := []core.Node{core.Text{Content: note, Style: core.Style{FontSize: 11, LineHeight: 16}, StyleFunc: ui.Colored(colors.Muted)}}
		if len(actions) != 0 {
			rows = append(rows, core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 6}, Children: actions})
		}
		if state.phase == tailcatListening {
			rows = append(rows, ui.Text(apptext.T("连接命令和浏览器链接都含凭据，请只分享给可信的使用者。"), 10.5, ui.Regular, colors.Faint))
		}
		return core.View{Style: core.Style{Gap: 5, Padding: core.Symmetric(4, 2)}, Children: rows}
	})
}
