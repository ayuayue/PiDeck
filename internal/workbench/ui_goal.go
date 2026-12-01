//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// goalStrip keeps the original objective readable and explains pauses.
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
		paused := s.goalPaused.Get()
		phase, tint := apptext.T("目标进行中"), colors.Accent
		detail := apptext.T("未完成会自动继续；暂停只停止后续轮次。")
		action := ui.Button{Text: apptext.T("暂停"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "goal-pause", OnPress: func() { a.pauseGoal(s) }}
		if paused {
			phase, tint = apptext.T("目标已暂停"), colors.Warn
			detail = s.goalPauseReason
			action = ui.Button{Text: apptext.T("继续"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "goal-resume", OnPress: func() { a.resumeGoal(s) }}
		}
		return core.View{TestID: "goal-strip", Style: core.Style{Gap: 8, MinWidth: core.Pt(0),
			Padding: core.All(viewkit.PanelGap), CornerRadius: 9, BorderWidth: 1, BorderColor: colors.Border(), Background: colors.Surface()}, Children: []core.Node{
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 8}, Children: []core.Node{
				ui.Icon(lucide.Target, viewkit.PanelIconSize, tint),
				ui.Text(phase, viewkit.PanelTextSize, ui.Semibold, tint),
				ui.Text(apptext.T("%d/%d 轮", s.goalRounds, goalMaxRounds), viewkit.PanelCaptionSize, ui.Regular, colors.Muted),
			}},
			core.Scroll{TestID: "goal-objective-scroll", StyleFunc: func() core.Style {
				return core.Style{MaxHeight: core.Pt(min(160, cx.Env().Window().Height*0.2)), MinWidth: core.Pt(0)}
			}, Children: []core.Node{
				core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset}, MinWidth: core.Pt(0)}, Children: []core.Node{
					core.Text{TestID: "goal-objective", Content: s.goalText, EllipsizeMode: core.EllipsizeClip,
						Style: core.Style{FontSize: a.readingFont(), LineHeight: a.readingLine(), MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)},
				}},
			}},
			core.Text{TestID: "goal-detail", Content: detail, Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: viewkit.PanelLineHeight, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Muted)},
			core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 8}, Children: []core.Node{
				action,
				ui.Button{Text: apptext.T("清除"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "goal-clear", OnPress: func() {
					a.askConfirm("清除目标", "将停止自动推进并清除这个目标。", "清除", func() { a.setAgentMode(s, modeNormal) })
				}},
			}},
		}}
	})
}
