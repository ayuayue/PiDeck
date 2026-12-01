//go:build !js && !android && !ios

package workbench

// The agent manager: every built-in, custom and plugin agent in one list,
// with a form that writes custom.json. Editing a built-in is not offered
// because an app update would overwrite it; make a custom copy instead.

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// agentsPane is the split pane drawing the list and the form.
func (a *app) agentsPane() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		choices := a.agentFileChoices(cx, func() bool { return true })
		return core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			_ = a.langRev.Get()
			editing := a.agentEditID.Get()
			list := core.Dynamic(func(cx *core.Scope) core.Node {
				colors := ui.ColorsOf(cx)
				var rows []core.Node
				snapshot, _ := choices.Get()
				for _, p := range a.agentOptions(choices) {
					agent := p
					icon := agent.Icon
					if icon == nil {
						icon = lucide.Bot
					}
					origin := apptext.T("内置")
					custom := agent.Plugin == "" && snapshot.custom[agent.ID]
					if agent.Plugin != "" {
						origin = apptext.T("插件") + " · " + agent.Plugin
					} else if custom {
						origin = apptext.T("自定义")
					}
					actions := []core.Node{
						ui.Button{Text: apptext.T("使用"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "agent-use-" + agent.ID,
							OnPress: func() {
								a.agentApply.Set(false)
								a.newPersonaSession(agent)
							}},
					}
					if custom {
						actions = append(actions,
							ui.Button{Text: apptext.T("编辑"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "agent-edit-" + agent.ID,
								OnPress: func() { a.editAgent(agent) }},
							ui.Button{Text: apptext.T("删除"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "agent-delete-" + agent.ID,
								Busy: a.agentWriting.Get, OnPress: func() { a.deleteAgent(agent) }},
						)
					}
					rowChildren := []core.Node{
						ui.Icon(icon, 14, colors.Muted),
						core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 1}, Children: []core.Node{
							core.Text{Content: apptext.T(agent.Name), MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
								Style: core.Style{FontSize: 12.5}, StyleFunc: ui.Colored(colors.Text)},
							core.Text{Content: apptext.T(agent.Description), MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
								Style: core.Style{FontSize: 10.5}, StyleFunc: ui.Colored(colors.Muted)},
							ui.Text(origin, 9, ui.Regular, colors.Faint),
						}},
					}
					rowChildren = append(rowChildren, actions...)
					rows = append(rows, core.View{TestID: "agent-manage-row-" + agent.ID,
						Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 9, MinHeight: core.Pt(46),
							Padding: core.Symmetric(4, 7), CornerRadius: 7},
						Children: rowChildren})
				}
				if len(rows) == 0 {
					message := apptext.T("还没有智能体。")
					if choices.Loading() {
						message = apptext.T("正在读取…")
					}
					rows = append(rows, core.Text{Content: message, Style: core.Style{FontSize: 11, Padding: core.All(8)},
						StyleFunc: ui.Colored(colors.Faint)})
				}
				return a.scrollStashFor("agentsPane:1").Bind(cx, core.Scroll{Style: ui.FillRest, Children: []core.Node{
					core.View{Style: core.Style{Gap: 1, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: rows}}})
			})

			fieldStyle := core.Style{Height: core.Pt(29), Padding: core.Symmetric(0, 8), CornerRadius: 6, FontSize: 11.5,
				Color: colors.Text(), Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder()}
			formTitle := apptext.T("新建智能体")
			if editing != "" {
				formTitle = apptext.T("编辑智能体")
			}
			errText := a.agentManageErr.Get()
			form := []core.Node{
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
					ui.Text(formTitle, 11, ui.Semibold, colors.Text),
					core.View{Style: core.Style{FlexGrow: 1}},
					core.Show{When: func() bool { return editing != "" }, Then: func(*core.Scope) core.Node {
						return ui.Button{Text: apptext.T("取消编辑"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
							OnPress: func() { a.resetAgentForm() }}
					}},
				}},
				core.View{Style: core.Style{Direction: core.Row, Gap: 6}, Children: []core.Node{
					core.View{Style: core.Style{Width: core.Pt(140)}, Children: []core.Node{
						core.Input{Value: a.agentEditKey.Get, OnChange: a.agentEditKey.Set, Placeholder: "id",
							Label: apptext.T("智能体 id"), TestID: "agent-field-id", Style: fieldStyle},
					}},
					core.View{Style: core.Style{Width: core.Pt(170)}, Children: []core.Node{
						core.Input{Value: a.agentEditName.Get, OnChange: a.agentEditName.Set, Placeholder: apptext.T("名称"),
							Label: apptext.T("智能体名称"), TestID: "agent-field-name", Style: fieldStyle},
					}},
					core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0)}, Children: []core.Node{
						core.Input{Value: a.agentEditDesc.Get, OnChange: a.agentEditDesc.Set, Placeholder: apptext.T("一句话说明"),
							Label: apptext.T("智能体说明"), TestID: "agent-field-desc", Style: fieldStyle},
					}},
				}},
				core.Input{Value: a.agentEditPrompt.Get, OnChange: a.agentEditPrompt.Set, Multiline: true,
					Placeholder: apptext.T("放在每个提问前面的工作方式，例如：先列风险，再给最小修复。"),
					Label:       apptext.T("智能体提示词"), TestID: "agent-field-prompt",
					Style: core.Style{MinHeight: core.Pt(84), Padding: core.Symmetric(6, 8), CornerRadius: 6, FontSize: 11.5,
						Color: colors.Text(), Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder()}},
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
					core.Show{When: func() bool { return strings.TrimSpace(errText) != "" }, Then: func(*core.Scope) core.Node {
						return core.Text{Content: a.agentManageErr.Get(), MaxLines: 2, Style: core.Style{FlexGrow: 1, FontSize: 10.5},
							StyleFunc: ui.Colored(colors.Danger)}
					}},
					core.View{Style: core.Style{FlexGrow: 1}},
					ui.Button{Text: apptext.T("保存智能体"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "agent-save",
						Busy: a.agentWriting.Get, OnPress: a.saveAgentForm},
				}},
			}

			formBlock := core.View{Style: core.Style{FlexShrink: 0, Gap: 6, Padding: core.Edges{Top: 10}, Borders: core.Edges{Top: 1},
				BorderColor: colors.Line()}, Children: form}
			return core.View{Style: core.Style{Direction: core.Column, FlexGrow: 1, MinHeight: core.Pt(0)}, Children: []core.Node{
				a.paneHeader("智能体", "智能体是一段放在每个提问前面的工作方式；会话绑定后一直生效，ACP 会话同样适用。",
					ui.Button{Text: apptext.T("新建"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "agent-new",
						OnPress: func() {
							a.resetAgentForm()
							a.agentManageErr.Set("")
						}}),
				core.View{Style: core.Style{Direction: core.Column, Gap: 10, FlexGrow: 1, FlexShrink: 1, MinHeight: core.Pt(0),
					Padding: core.Edges{Top: 12, Left: 18, Right: 18, Bottom: 14}}, Children: []core.Node{list, formBlock}},
			}}
		})
	})
}
