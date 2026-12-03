//go:build !js && !android && !ios

package workbench

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) agentFormDialog() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		field := func(label, id string, value func() string, change func(string), multiline bool) core.Node {
			return core.View{Style: core.Style{Gap: 6, MinWidth: core.Pt(0), FlexShrink: 0}, Children: []core.Node{
				core.Text{ContentFunc: func() string { a.langRev.Get(); return apptext.T(label) },
					Style: core.Style{FontSize: viewkit.PanelCaptionSize, FontWeight: ui.Medium}, StyleFunc: ui.Colored(colors.Muted)},
				core.Input{Value: value, OnChange: change, TestID: id, Multiline: multiline,
					LabelFunc: func() string { a.langRev.Get(); return apptext.T(label) },
					StyleFunc: func() core.Style {
						st := core.Style{Height: core.Pt(viewkit.PanelFieldHeight * core.Points(max(1, cx.Env().FontScale()))), Padding: core.Symmetric(7, 10), CornerRadius: 6,
							FontSize: viewkit.PanelTextSize, Color: colors.Text(), CaretColor: colors.Accent(), SelectionColor: colors.Now().Selection,
							Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(), MinWidth: core.Pt(0)}
						if multiline {
							st.Height = core.Pt(160)
							st.FontFamily = viewkit.MonoFont()
						}
						return st
					}},
			}}
		}
		return ui.Dialog{
			Open: func() bool { return a.agentEditKey.Get() != "" },
			OnOpenChange: func(open bool, _ base.Reason) {
				if !open {
					a.resetAgentForm()
				}
			},
			TitleFunc: func() string {
				a.langRev.Get()
				if a.agentEditID.Get() != "" {
					return apptext.T("编辑智能体")
				}
				return apptext.T("新建智能体")
			},
			TestID:    "agent-form",
			StyleFunc: func() core.Style { return core.Style{Width: a.dialogWidth(viewkit.DialogEditorWidth)} },
			Children: []core.Node{core.Scroll{TestID: "agent-editor-scroll", Style: core.Style{MinHeight: core.Pt(0), FlexShrink: 1}, Children: []core.Node{
				core.View{Style: core.Style{Gap: 14, Padding: core.Edges{Right: viewkit.PanelInset, Bottom: 4}, MinWidth: core.Pt(0)}, Children: []core.Node{
					field("智能体名称", "agent-field-name", a.agentEditName.Get, a.agentEditName.Set, false),
					field("智能体说明", "agent-field-desc", a.agentEditDesc.Get, a.agentEditDesc.Set, false),
					field("智能体提示词", "agent-field-prompt", a.agentEditPrompt.Get, a.agentEditPrompt.Set, true),
				}},
			}}},
			Footer: []core.Node{core.View{Style: core.Style{Gap: 8, FlexGrow: 1, Width: core.Pct(100), MinWidth: core.Pt(0)}, Children: []core.Node{
				core.Show{When: func() bool { return strings.TrimSpace(a.agentManageErr.Get()) != "" }, Then: func(*core.Scope) core.Node {
					return core.Scroll{TestID: "agent-error-scroll", Style: core.Style{FlexShrink: 1, MinHeight: core.Pt(0), MinWidth: core.Pt(0)},
						StyleFunc: func() core.Style {
							return core.Style{MaxHeight: core.Pt(3 * viewkit.PanelLineHeight * core.Points(max(1, cx.Env().FontScale())))}
						}, Children: []core.Node{core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset}, MinWidth: core.Pt(0)}, Children: []core.Node{
							core.Text{ContentFunc: a.agentManageErr.Get, TestID: "agent-error",
								Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: 18}, StyleFunc: ui.Colored(colors.Danger)},
						}}}}
				}},
				core.View{Style: core.Style{Direction: core.Row, JustifyContent: core.JustifyEnd, Wrap: core.Wrap, Gap: 8, MinWidth: core.Pt(0)}, Children: []core.Node{
					viewkit.WrappingButton(ui.Button{TextFunc: func() string { a.langRev.Get(); return apptext.T("取消") }, Variant: ui.ButtonGhost, Size: ui.SizeSmall,
						TestID: "agent-cancel", OnPress: a.resetAgentForm}),
					viewkit.WrappingButton(ui.Button{TextFunc: func() string { a.langRev.Get(); return apptext.T("保存智能体") }, Icon: lucide.Check, TestID: "agent-save",
						Variant: ui.ButtonPrimary, Size: ui.SizeSmall, Busy: a.agentWriting.Get, OnPress: a.saveAgentForm}),
				}},
			}}},
		}
	})
}

func (a *app) agentManagementPreview(cx *core.Scope, p agentPersona, custom bool, edit func()) core.Node {
	colors := ui.ColorsOf(cx)
	actions := []core.Node{ui.Button{Text: apptext.T("使用"), Icon: lucide.Play, TestID: "agent-detail-use-" + p.ID,
		OnPress: func() { a.agentApply.Set(false); a.newPersonaSession(p) }}}
	if custom {
		actions = append(actions, ui.Button{Text: apptext.T("编辑"), Icon: lucide.SquarePen, Variant: ui.ButtonTinted,
			TestID: "agent-detail-edit-" + p.ID, OnPress: edit})
	}
	return core.View{TestID: "agent-detail-" + p.ID, Style: ui.FillRest, Children: []core.Node{
		core.View{Style: core.Style{Gap: 10, Padding: core.All(viewkit.PanelInset), FlexShrink: 0}, Children: []core.Node{
			core.Text{Content: apptext.T(p.Name), Style: core.Style{FontSize: viewkit.PanelTitleSize, FontWeight: ui.Semibold}, StyleFunc: ui.Colored(colors.Text)},
			resourceParagraph(cx, apptext.T(p.Description)),
			core.View{Style: core.Style{Direction: core.Row, Gap: 8, Wrap: core.Wrap}, Children: actions},
		}},
		core.Scroll{TestID: "agent-prompt-preview", Style: ui.FillRest, Children: []core.Node{
			core.View{Style: core.Style{Padding: core.All(viewkit.PanelInset), Gap: 12, MinWidth: core.Pt(0)}, Children: []core.Node{
				ui.Text(apptext.T("提示词"), viewkit.PanelCaptionSize, ui.Semibold, colors.Accent),
				core.Text{Content: p.Prompt, Selectable: core.SelectableOn,
					Style: core.Style{FontSize: viewkit.PanelTextSize, LineHeight: viewkit.PanelLineHeight, FontFamily: viewkit.MonoFont()}, StyleFunc: ui.Colored(colors.Text)},
			}},
		}},
	}}
}
