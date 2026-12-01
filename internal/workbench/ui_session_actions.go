//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// sessionRunMenuItems shares lifecycle actions across the toolbar, tabs and rail.
func (a *app) sessionRunMenuItems(sess func() *session) []core.Node {
	return []core.Node{core.Dynamic(func(cx *core.Scope) core.Node {
		s := sess()
		if s == nil {
			return nil
		}
		colors := ui.ColorsOf(cx)
		label, icon, tint := "启动 Agent", lucide.Play, colors.Up
		if s.hasAgent() {
			label, icon, tint = "重启 Agent", lucide.RefreshCw, colors.Warn
		}
		primary := ui.MenuItem{Text: apptext.T(label), Leading: ui.Icon(icon, 13.5, tint),
			Disabled: func() bool { return !sess().canControlAgent() }, OnSelect: func() { a.askRestartAgent(sess()) }}
		stop := ui.MenuItem{Text: apptext.T("停止当前运行"), Leading: ui.Icon(lucide.Square, 13.5, colors.Danger),
			Disabled: func() bool { return !sess().canControlAgent() || !sess().busy() }, OnSelect: func() { a.stop(sess()) }}
		reloadResources := ui.MenuItem{Text: apptext.T("重载"), TestID: "session-reload-resources", Leading: ui.Icon(lucide.RotateCw, 13.5, colors.Info),
			Disabled: func() bool { return !sess().canReloadResources() }, OnSelect: func() { a.reloadResources(sess()) }}
		reload := ui.MenuItem{Text: apptext.T("重新读取会话"), Leading: ui.Icon(lucide.ListRestart, 13.5, colors.Info),
			Disabled: func() bool { return !sess().canReloadSession() }, OnSelect: func() { a.reloadSession(sess()) }}
		close := ui.MenuItem{Text: apptext.T("关闭 Agent"), Leading: ui.Icon(lucide.Power, 13.5, colors.Danger),
			Disabled: func() bool { return !sess().canControlAgent() || !sess().hasAgent() }, OnSelect: func() { a.askCloseAgent(sess()) }}
		return core.View{Children: []core.Node{primary, stop, reloadResources, reload, close}}
	})}
}

// sessionToolbar stays outside the scrolling tabs so actions remain reachable.
func (a *app) sessionToolbar() core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		s := a.active()
		if s == nil || (a.paneVisible() && !a.filePaneVisible()) {
			return nil
		}
		colors := ui.ColorsOf(cx)
		return core.View{TestID: "session-toolbar", Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 2, FlexShrink: 0}, Children: []core.Node{
			core.Dynamic(func(cx *core.Scope) core.Node {
				label, icon, tint := "启动 Agent", lucide.Play, colors.Up
				if s.hasAgent() {
					label, icon, tint = "重启 Agent", lucide.RefreshCw, colors.Warn
				}
				if s.agentStopping {
					label = "正在关闭 Agent…"
					if s.restarting {
						label = "正在重启 Agent…"
					}
				}
				return hint(label, ui.IconButton{Icon: icon, Label: apptext.T(label), TestID: "session-agent-toggle", Size: 28, IconSize: 14, Tint: tint,
					Disabled: func() bool { return !s.canControlAgent() }, OnPress: func() { a.askRestartAgent(s) }})
			}),
			hint("重新读取会话", ui.IconButton{Icon: lucide.ListRestart, Label: apptext.T("重新读取会话"), TestID: "session-reload", Size: 28, IconSize: 14, Tint: colors.Info,
				Disabled: func() bool { return !s.canReloadSession() }, OnPress: func() { a.reloadSession(s) }}),
			ui.Menu{Placement: core.PlaceBottom, Align: core.AlignEnd, TestID: "session-actions",
				Trigger:  ui.Button{Icon: lucide.Ellipsis, Label: apptext.T("更多会话操作"), Variant: ui.ButtonGhost, Side: 28, IconSize: 14},
				Children: a.tabMenuItems(func() string { return s.ID })},
		}}
	})
}
