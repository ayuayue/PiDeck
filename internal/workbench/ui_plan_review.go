//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// planReview keeps the proposed work visible before its approval actions.
// Only the document scrolls, so long plans cannot push approval offscreen.
func (a *app) planReview(s *session, ask *extensionAsk) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		var actions []core.Node
		for i, opt := range ask.Choices {
			choice := opt
			variant := ui.ButtonSecondary
			if i == 0 {
				variant = ui.ButtonPrimary
			}
			actions = append(actions, ui.Button{Text: choice.Label, Variant: variant,
				TestID:  "ask-option-" + choice.Value,
				OnPress: func() { a.chooseAskOption(s, ask, choice) }})
		}
		return core.View{TestID: "plan-review", StyleFunc: func() core.Style {
			return askCardStyle(colors).Merge(core.Style{Padding: core.All(viewkit.PanelInset), Gap: viewkit.PanelGap})
		}, Children: []core.Node{
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignStart, Gap: 8}, Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap,
					FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 8}, Children: []core.Node{
					ui.Icon(lucide.ListChecks, viewkit.PanelIconSize, colors.Accent),
					ui.Text(apptext.T("计划"), viewkit.PanelTitleSize, ui.Semibold, colors.Text),
					core.View{Style: core.Style{Padding: core.Symmetric(3, 8), CornerRadius: 6},
						StyleFunc: ui.Filled(colors.Inset), Children: []core.Node{
							ui.Text(apptext.T("等待确认"), viewkit.PanelCaptionSize, ui.Medium, colors.Muted),
						}},
				}},
				core.View{Style: core.Style{FlexShrink: 0}, Children: []core.Node{
					ui.IconButton{Icon: lucide.X, Label: apptext.T("关闭"), Size: viewkit.PanelActionSize,
						TestID: "ask-card-close", OnPress: func() { a.closeAsk(s, ask) }},
				}},
			}},
			core.Text{Content: ask.Title, Style: core.Style{FontSize: viewkit.PanelTextSize, LineHeight: viewkit.PanelLineHeight},
				StyleFunc: ui.Colored(colors.Muted)},
			core.Scroll{TestID: "plan-review-scroll", StyleFunc: func() core.Style {
				return core.Style{MaxHeight: core.Pt(min(480, cx.Env().Window().Height*0.45)), MinWidth: core.Pt(0)}
			}, Children: []core.Node{
				core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset}}, Children: []core.Node{
					core.View{TestID: "plan-review-content", Style: core.Style{MinWidth: core.Pt(0)}, Children: []core.Node{
						viewkit.MarkdownSized(ask.Message, nil, false, a.readingFont(), a.readingLine(), core.Style{}),
					}},
				}},
			}},
			core.View{StyleFunc: func() core.Style {
				return core.Style{Gap: 8, Padding: core.Edges{Top: viewkit.PanelGap},
					Borders: core.Edges{Top: 1}, BorderColors: core.EdgeColors{Top: colors.Line()}}
			}, Children: []core.Node{
				core.Text{Content: apptext.T("先不执行会保持只读，可继续发送消息调整计划。"),
					Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: viewkit.PanelLineHeight}, StyleFunc: ui.Colored(colors.Muted)},
				core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 8}, Children: actions},
			}},
		}}
	})
}
