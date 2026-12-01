//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// agentsPane keeps the searchable catalog beside a stable editor. A new file
// snapshot only replaces list rows; it cannot replace a draft being typed.
func (a *app) agentsPane() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		choices := a.agentFileChoices(cx, func() bool { return true })
		query, source, preview := core.NewSignal(cx, ""), core.NewSignal(cx, ""), core.NewSignal(cx, "")
		wide := core.NewSignal(cx, true)
		origin := func(p agentPersona) (string, bool) {
			snapshot, _ := choices.Get()
			if p.Plugin != "" {
				return "plugin", false
			}
			if snapshot.custom[p.ID] {
				return "custom", true
			}
			return "builtin", false
		}
		count := func(kind string) func() int {
			return func() int {
				n := 0
				for _, p := range a.agentOptions(choices) {
					if from, _ := origin(p); kind == "" || from == kind {
						n++
					}
				}
				return n
			}
		}
		var filters []core.Node
		for _, f := range []struct{ id, label string }{{"", "全部"}, {"builtin", "内置"}, {"custom", "自定义"}, {"plugin", "插件"}} {
			filters = append(filters, a.managementFilter(cx, "agent-filter-"+f.id, f.label, count(f.id),
				func() bool { return source.Get() == f.id }, func() { source.Set(f.id) }))
		}
		list := core.Dynamic(func(cx *core.Scope) core.Node {
			a.langRev.Get()
			var shown []agentPersona
			for _, p := range a.agentOptions(choices) {
				from, _ := origin(p)
				if (source.Get() == "" || source.Get() == from) && resourceMatches(query.Get(), p.ID, apptext.T(p.Name), apptext.T(p.Description), p.Plugin) {
					shown = append(shown, p)
				}
			}
			if len(shown) == 0 {
				message := apptext.T("没有匹配的智能体。")
				if choices.Loading() {
					message = apptext.T("正在读取…")
				}
				return resourceEmpty(cx, message, "")
			}
			return core.List{TestID: "agent-manage-list", Count: func() int { return len(shown) }, Key: func(i int) any { return shown[i].ID },
				Style: ui.FillRest, Gap: 8, EstimatedSize: 112,
				Row: func(cx *core.Scope, row core.ListRow) core.Node {
					return core.Each(func() []agentPersona {
						i := row.Index()
						if i >= len(shown) {
							return nil
						}
						return shown[i : i+1]
					}, func(p agentPersona) string { return p.ID }, func(cx *core.Scope, get func() agentPersona, _ func() int) core.Node {
						p := get()
						from, custom := origin(p)
						return core.View{Style: core.Style{Padding: core.Edges{Left: 12, Right: viewkit.PanelInset}}, Children: []core.Node{
							a.agentManagementCard(cx, p, from, custom, func() bool { return preview.Get() == p.ID || a.agentEditID.Get() == p.ID },
								func() { preview.Set(p.ID) }, func() { preview.Set(""); a.editAgent(p) }),
						}}
					})
				}}
		})
		editor := core.NewHolder(cx, func(*core.Scope) core.Node { return a.agentManagementEditor() })
		detail := core.Dynamic(func(cx *core.Scope) core.Node {
			if preview.Get() != "" {
				for _, p := range a.agentOptions(choices) {
					if p.ID == preview.Get() {
						_, custom := origin(p)
						return a.agentManagementPreview(cx, p, custom, func() { preview.Set(""); a.editAgent(p) })
					}
				}
			}
			return editor.Place()
		})
		return core.View{Style: ui.FillRest.Merge(core.Style{FlexBasis: core.Pct(0)}), Children: []core.Node{
			a.managementHeader(cx, "智能体", "智能体是一段放在每个提问前面的工作方式；会话绑定后一直生效，ACP 会话同样适用。", lucide.Bot,
				ui.Button{TextFunc: func() string { a.langRev.Get(); return apptext.T("新建智能体") }, Icon: lucide.Plus, TestID: "agent-new",
					OnPress: func() { preview.Set(""); a.resetAgentForm(); a.agentManageErr.Set("") }}),
			core.View{TestID: "agent-management-layout", OnLayout: func(b core.Bounds) { wide.Set(b.Size.Width >= 720) },
				Style: ui.FillRest.Merge(core.Style{FlexBasis: core.Pct(0), Gap: viewkit.PanelGap, Padding: core.All(viewkit.PanelInset)}),
				StyleFunc: func() core.Style {
					if wide.Get() {
						return core.Style{Direction: core.Row}
					}
					return core.Style{Direction: core.Column}
				}, Children: []core.Node{
					core.View{TestID: "agent-catalog", StyleFunc: func() core.Style {
						st := core.Style{MinWidth: core.Pt(0), MinHeight: core.Pt(0), FlexShrink: 1, Gap: 12}
						if wide.Get() {
							st.Width = core.Pct(48)
						} else {
							st.Height = core.Pct(38)
						}
						return st
					}, Children: []core.Node{
						a.managementSearch(cx, "agent-search", "搜索智能体…", query.Get, query.Set),
						core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 4}, Children: filters},
						managementPanel(cx, "agent-catalog-panel", ui.FillRest.Merge(core.Style{Padding: core.Edges{Top: 12, Bottom: 12}}), list),
					}},
					managementPanel(cx, "agent-inspector", ui.FillRest, detail),
				}},
		}}
	})
}

func (a *app) agentManagementCard(cx *core.Scope, p agentPersona, source string, custom bool, selected func() bool, selectItem, edit func()) core.Node {
	colors := ui.ColorsOf(cx)
	icon := p.Icon
	if icon == nil {
		icon = lucide.Bot
	}
	origin := apptext.T("内置")
	if source == "custom" {
		origin = apptext.T("自定义")
	} else if source == "plugin" {
		origin = apptext.T("插件") + " · " + p.Plugin
	}
	actions := []core.Node{managementTag(cx, origin, colors.Muted), core.View{Style: core.Style{FlexGrow: 1}},
		ui.Button{Text: apptext.T("使用"), Icon: lucide.Play, Variant: ui.ButtonTinted, Size: ui.SizeSmall, TestID: "agent-use-" + p.ID,
			OnPress: func() { a.agentApply.Set(false); a.newPersonaSession(p) }}}
	if custom {
		actions = append(actions,
			ui.IconButton{Icon: lucide.SquarePen, Label: apptext.T("编辑"), TestID: "agent-edit-" + p.ID, Tint: colors.Accent,
				Size: viewkit.PanelControlSize, IconSize: viewkit.PanelDetailIconSize, OnPress: edit},
			ui.IconButton{Icon: lucide.Trash, Label: apptext.T("删除"), TestID: "agent-delete-" + p.ID, Tint: colors.Danger,
				Size: viewkit.PanelControlSize, IconSize: viewkit.PanelDetailIconSize, Disabled: a.agentWriting.Get, OnPress: func() { a.deleteAgent(p) }})
	}
	return core.View{TestID: "agent-manage-row-" + p.ID, StyleFunc: func() core.Style {
		st := core.Style{Gap: 4, MinWidth: core.Pt(0), Padding: core.All(8), CornerRadius: 7, BorderWidth: 1, BorderColor: colors.Line()}
		if selected() {
			st.Background, st.BorderColor = ui.Alpha(colors.Accent(), 0.07), ui.Alpha(colors.Accent(), 0.35)
		}
		return st
	}, Children: []core.Node{
		ui.Press{TestID: "agent-select-" + p.ID, Label: apptext.T(p.Name), OnPress: selectItem,
			Style:     core.Style{Direction: core.Row, AlignItems: core.AlignStart, Gap: 10, MinWidth: core.Pt(0)},
			StyleFunc: func() core.Style { return core.Style{FocusVisible: ui.FocusRing(cx, -2), CornerRadius: 5} },
			Children: []core.Node{ui.Icon(icon, viewkit.PanelIconSize, colors.Accent),
				core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 4}, Children: []core.Node{
					core.Text{Content: apptext.T(p.Name), MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
						Style: core.Style{FontSize: viewkit.PanelTextSize, FontWeight: ui.Semibold}, StyleFunc: ui.Colored(colors.Text)},
					core.Text{Content: apptext.T(p.Description), MaxLines: 2, EllipsizeMode: core.EllipsizeTail,
						Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: 18}, StyleFunc: ui.Colored(colors.Muted)},
				}},
			}},
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 4, MinWidth: core.Pt(0)}, Children: actions},
	}}
}
