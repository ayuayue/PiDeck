//go:build !js && !android && !ios

package workbench

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// goalStrip keeps progress and actions compact, with the original objective
// available on demand instead of taking space from the conversation.
func (a *app) goalStrip(s *session) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		if s == nil {
			return nil
		}
		_ = s.uiSeq.Get()
		if s.agentMode.Get() != modeGoal || (s.goalRounds == 0 && !s.goalPaused.Get()) {
			return nil
		}
		colors := ui.ColorsOf(cx)
		paused, expanded := s.goalPaused.Get(), s.goalExpanded
		phase, tint := apptext.T("目标进行中"), colors.Accent
		detail := apptext.T("未完成会自动继续；暂停只停止后续轮次。")
		action := ui.Button{Text: apptext.T("暂停"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "goal-pause", OnPress: func() { a.pauseGoal(s) }}
		if paused {
			phase, tint = apptext.T("目标已暂停"), colors.Warn
			detail = s.goalPauseReason
			action = ui.Button{Text: apptext.T("继续"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "goal-resume", OnPress: func() { a.resumeGoal(s) }}
		}
		toggleLabel, chevron := apptext.T("展开"), lucide.ChevronDown
		if expanded {
			toggleLabel, chevron = apptext.T("收起"), lucide.ChevronUp
		}
		children := []core.Node{
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 4, MinWidth: core.Pt(0)}, Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, FlexGrow: 1}, Children: []core.Node{
					ui.Icon(lucide.Target, viewkit.PanelDetailIconSize, tint),
					ui.Text(phase, viewkit.PanelTextSize, ui.Semibold, tint),
					ui.Text(apptext.T("%d/%d 轮", s.goalRounds, goalMaxRounds), viewkit.PanelCaptionSize, ui.Regular, colors.Muted),
				}},
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 4}, Children: []core.Node{
					action,
					ui.Button{Text: apptext.T("清除"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "goal-clear", OnPress: func() {
						a.askConfirm("清除目标", "将停止自动推进并清除这个目标。", "清除", func() { a.setAgentMode(s, modeNormal) })
					}},
				}},
			}},
			core.View{TestID: "goal-toggle", Role: core.RoleButton, Label: toggleLabel,
				OnPress: func(core.PressEvent) { s.goalExpanded = !s.goalExpanded; a.bumpSessionUI(s) },
				Style:   core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, MinWidth: core.Pt(0), MinHeight: core.Pt(viewkit.PanelActionSize), CornerRadius: 4},
				StyleFunc: func() core.Style {
					return core.Style{Hover: &core.Style{Background: colors.Hover()}, FocusVisible: ui.FocusRing(cx, -2)}
				}, Children: []core.Node{
					core.Text{TestID: "goal-summary", Content: strings.TrimSpace(strings.SplitN(s.goalText, "\n", 2)[0]), MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
						Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: viewkit.PanelTextSize, LineHeight: viewkit.PanelLineHeight}, StyleFunc: ui.Colored(colors.Muted)},
					ui.Icon(chevron, viewkit.PanelDetailIconSize, colors.Faint),
				}},
		}
		if expanded {
			children = append(children, core.Scroll{TestID: "goal-objective-scroll", StyleFunc: func() core.Style {
				return core.Style{MaxHeight: core.Pt(min(160, cx.Env().Window().Height*0.2)), MinWidth: core.Pt(0)}
			}, Children: []core.Node{
				core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset}, MinWidth: core.Pt(0)}, Children: []core.Node{
					core.Text{TestID: "goal-objective", Content: s.goalText, EllipsizeMode: core.EllipsizeClip,
						Style: core.Style{FontSize: a.readingFont(), LineHeight: a.readingLine(), MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)},
				}},
			}})
		}
		if paused || expanded {
			lines := 1
			if expanded {
				lines = 0
			}
			children = append(children, core.Text{TestID: "goal-detail", Content: detail, MaxLines: lines, EllipsizeMode: core.EllipsizeTail,
				Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: viewkit.PanelLineHeight, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Muted)})
		}
		return core.View{TestID: "goal-strip", Style: core.Style{Gap: 4, MinWidth: core.Pt(0),
			Padding: core.Symmetric(viewkit.PanelGap/2, viewkit.PanelGap), CornerRadius: 9, BorderWidth: 1, BorderColor: colors.Border(), Background: colors.Surface()}, Children: children}
	})
}
