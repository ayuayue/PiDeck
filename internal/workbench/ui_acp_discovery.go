//go:build !js && !android && !ios

package workbench

import (
	"strings"

	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
)

func (a *app) nativeSessionDialog() core.Node {
	return ui.Dialog{
		Open: func() bool { return a.nativeDiscovery.Get().project != nil },
		OnOpenChange: func(open bool, _ base.Reason) {
			if !open {
				a.closeNativeSessionDiscovery()
			}
		},
		Title: apptext.T("外部 Agent 会话"), TestID: "native-sessions-dialog",
		Style: core.Style{Width: a.dialogWidth(), MaxHeight: core.Pt(640)},
		Children: []core.Node{
			core.Dynamic(func(cx *core.Scope) core.Node {
				if ws := a.nativeDiscovery.Get().project; ws != nil {
					return ui.Text(ws.label(), 12, ui.Medium, ui.ColorsOf(cx).Muted)
				}
				return nil
			}),
			core.Input{Value: a.nativeDiscoveryQuery.Get, OnChange: func(query string) {
				a.nativeDiscoveryLimit.Set(projectSessionStep)
				a.nativeDiscoveryQuery.Set(query)
			}, Disabled: func() bool { return a.nativeDiscovery.Get().preview != nil },
				Placeholder: apptext.T("搜索会话"), Label: apptext.T("搜索会话"), TestID: "native-sessions-search",
				StyleFunc: func() core.Style {
					colors := ui.ColorsOf(a.cx)
					return core.Style{Height: core.Pt(32), Padding: core.Symmetric(0, 9), CornerRadius: 7,
						Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(),
						Color: colors.Text(), FontSize: 12}
				}},
			a.nativeSessionResults(),
		},
		Footer: []core.Node{
			core.Dynamic(func(*core.Scope) core.Node {
				if a.nativeDiscovery.Get().preview != nil {
					return ui.Button{Text: apptext.T("返回"), Size: ui.SizeSmall, TestID: "native-preview-back",
						OnPress: func() {
							state := a.nativeDiscovery.GetUntracked()
							state.preview = nil
							a.nativeDiscovery.Set(state)
						}}
				}
				return ui.Button{Text: apptext.T("重新扫描"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
					OnPress: func() { a.discoverNativeSessions(a.nativeDiscovery.GetUntracked().project) }}
			}),
			ui.Button{Text: apptext.T("关闭"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				OnPress: a.closeNativeSessionDiscovery},
		},
	}
}

func (a *app) nativeSessionResults() core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		state := a.nativeDiscovery.Get()
		if state.project == nil {
			return nil
		}
		if state.preview != nil {
			return a.nativeSessionPreviewView(cx, state)
		}
		colors := ui.ColorsOf(cx)
		query := strings.ToLower(strings.TrimSpace(a.nativeDiscoveryQuery.Get()))
		limit := a.nativeDiscoveryLimit.Get()
		var nodes []core.Node
		for _, failure := range state.errors {
			nodes = append(nodes, core.Text{Content: failure, TestID: "native-sessions-error",
				Style: core.Style{FontSize: 12}, StyleFunc: ui.Colored(colors.Muted)})
		}
		var shown []nativeAgentSession
		more := false
		for _, ref := range state.rows {
			title := firstNonEmpty(strings.TrimSpace(ref.Title), ref.SessionID)
			if !strings.Contains(strings.ToLower(title+" "+ref.name+" "+ref.SessionID), query) {
				continue
			}
			if len(shown) == limit {
				more = true
				break
			}
			shown = append(shown, ref)
		}
		nodes = append(nodes, core.Each(func() []nativeAgentSession { return shown }, nativeAgentSession.appID, func(cx *core.Scope, get func() nativeAgentSession, _ func() int) core.Node {
			ref := get()
			title := firstNonEmpty(strings.TrimSpace(ref.Title), ref.SessionID)
			detail := ref.name
			if !ref.resumable {
				detail += " · " + apptext.T("仅查看")
			}
			if !ref.Updated.IsZero() {
				detail += " · " + ref.Updated.Local().Format("2006-01-02 15:04")
			}
			return core.View{
				Role: core.RoleButton, Label: title + " · " + detail, TestID: "native-session-row",
				OnPress: func(core.PressEvent) { a.openNativeAgentSession(state.project, get()) },
				StyleFunc: func() core.Style {
					return core.Style{Padding: core.Symmetric(5, 8), Gap: 3, MinWidth: core.Pt(0), CornerRadius: ui.RadiusControl,
						Hover: &core.Style{Background: colors.Hover()}, FocusVisible: ui.FocusRing(cx, -2)}
				},
				Children: []core.Node{
					core.Text{Content: title, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
						Style: core.Style{FontSize: 13, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)},
					ui.Text(detail, 11, ui.Regular, colors.Muted),
				},
			}
		}))
		if more {
			nodes = append(nodes, ui.Button{Text: apptext.T("更多"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				OnPress: func() { a.nativeDiscoveryLimit.Update(func(n int) int { return n + projectSessionStep }) }})
		}
		if state.pending > 0 {
			nodes = append(nodes, ui.Text(apptext.T("正在扫描外部会话…"), 12, ui.Regular, colors.Muted))
		} else if len(shown) == 0 {
			nodes = append(nodes, ui.Text(apptext.T("没有匹配的会话"), 12, ui.Regular, colors.Muted))
		}
		return a.scrollStashFor("native-session-results").Bind(cx, core.Scroll{
			Style:    core.Style{MaxHeight: core.Pt(360), MinWidth: core.Pt(0)},
			Children: []core.Node{core.View{Style: core.Style{Gap: 4, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: nodes}},
		})
	})
}

func (a *app) nativeSessionPreviewView(cx *core.Scope, state nativeSessionDiscovery) core.Node {
	preview := state.preview
	ref := preview.ref
	colors := ui.ColorsOf(cx)
	text := firstNonEmpty(preview.err, preview.text)
	if preview.loading {
		text = apptext.T("正在读取…")
	} else if text == "" {
		text = apptext.T("此会话只有会话信息可查看。")
	}
	nodes := []core.Node{
		ui.Text(firstNonEmpty(strings.TrimSpace(ref.Title), ref.SessionID), 14, ui.Medium, colors.Text),
		ui.Text(ref.name+" · "+ref.SessionID, 11, ui.Regular, colors.Muted),
		core.Text{Content: text, TestID: "native-preview-text", Selectable: core.SelectableOn,
			Style: core.Style{FontSize: 13, LineHeight: 20}, StyleFunc: ui.Colored(colors.Text)},
	}
	for _, candidate := range state.rows {
		if candidate.PresetID == ref.PresetID && candidate.SessionID == ref.SessionID && candidate.resumable {
			nodes = append(nodes, ui.Button{Text: apptext.T("打开会话"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
				OnPress: func() { a.openNativeAgentSession(state.project, candidate) }})
			break
		}
	}
	return core.Scroll{Style: core.Style{MaxHeight: core.Pt(360), MinWidth: core.Pt(0)},
		Children: []core.Node{core.View{Style: core.Style{Gap: 8, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: nodes}}}
}
