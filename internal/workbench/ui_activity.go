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

// activityRow is one started session at work: waiting for an answer or
// still running. Picking it returns to the conversation that owns it.
func (a *app) activityRow(item activityItem, colors ui.Colors) core.Node {
	s := item.session
	label, icon, testID := apptext.T("正在运行"), lucide.Loader, "activity-running-"
	if item.waiting > 0 {
		label, icon, testID = apptext.T("需要确认"), lucide.BadgeQuestionMark, "activity-waiting-"
	}
	meta := projectLabel(s.WS)
	if !item.updated.IsZero() {
		meta += " · " + viewkit.WhenText(item.updated, a.cx.Now())
	}
	if item.waiting > 1 {
		meta += " · " + apptext.T("还有 %d 个问题", item.waiting-1)
	}
	return core.View{
		OnPress: func(core.PressEvent) { a.selectSession(s) },
		Role:    core.RoleButton, Label: label + " · " + s.title.Get(), TestID: testID + s.ID,
		StyleFunc: func() core.Style {
			return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8,
				MinHeight: core.Pt(44), Padding: core.Symmetric(8, 8), CornerRadius: 7,
				Hover: &core.Style{Background: colors.Hover()}, Active: &core.Style{Background: colors.Pressed()}}
		},
		Children: []core.Node{
			ui.IconOf(icon, 14, colors.Warn),
			core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
				core.Text{Content: s.title.Get(), MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FontSize: 13.5, LineHeight: 19, FontWeight: ui.Medium}, StyleFunc: ui.Colored(colors.Text)},
				core.Text{Content: meta, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FontSize: 11, LineHeight: 15}, StyleFunc: ui.Colored(colors.Faint)},
			}},
			core.View{Style: core.Style{Padding: core.Symmetric(3, 7), CornerRadius: 9, Background: colors.Inset()},
				Children: []core.Node{ui.Text(label, 10, ui.Medium, colors.Muted)}},
		},
	}
}

// activityViewSwitch picks the activity column's view: the sessions at
// work now, or the ones that changed last.
func (a *app) activityViewSwitch() core.Node {
	return core.Dynamic(func(*core.Scope) core.Node {
		live, recent := ui.ButtonSecondary, ui.ButtonGhost
		if a.activityView.Get() == activityViewRecent {
			live, recent = recent, live
		}
		return core.View{Style: core.Style{Direction: core.Row, Gap: 2, Padding: core.Symmetric(2, 4)}, Children: []core.Node{
			ui.Button{Text: apptext.T("进行中"), Icon: lucide.Activity, Variant: live, Size: ui.SizeSmall, TestID: "activity-view-live",
				OnPress: func() { a.setActivityView(activityViewLive) }},
			ui.Button{Text: apptext.T("最近"), Icon: lucide.Clock, Variant: recent, Size: ui.SizeSmall, TestID: "activity-view-recent",
				OnPress: func() { a.setActivityView(activityViewRecent) }},
		}}
	})
}

// railRecent lists the sessions that changed last, newest first, a page
// of recentPageSize at a time out of at most recentLimit.
func (a *app) railRecent() core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		query := strings.ToLower(strings.TrimSpace(a.filter.Get()))
		list := a.recentSessions(query)
		if len(list) == 0 {
			text := apptext.T("还没有会话")
			if query != "" {
				text = apptext.T("没有匹配的会话")
			}
			return core.View{TestID: "recent-empty", Style: core.Style{Gap: 6, Padding: core.Symmetric(18, 10), AlignItems: core.AlignCenter}, Children: []core.Node{
				ui.Icon(lucide.Clock, 20, colors.Faint),
				core.Text{Content: text, Style: core.Style{FontSize: 12.5, TextAlign: core.TextAlignCenter}, StyleFunc: ui.Colored(colors.Muted)},
			}}
		}
		rows, page, pages := sessionPage(list, a.recentPage.Get(), recentPageSize)
		children := make([]core.Node, 0, len(rows)+1)
		for _, s := range rows {
			children = append(children, a.recentRow(s, colors))
		}
		if pages > 1 {
			children = append(children, core.View{Style: core.Style{Direction: core.Row, JustifyContent: core.JustifyCenter, Padding: core.Edges{Top: 4}},
				Children: []core.Node{ui.Pagination{Page: func() int { return page }, TotalPages: func() int { return pages }, VisiblePages: 2,
					Compact: func() bool { return true }, Label: apptext.T("会话分页"), PreviousLabel: apptext.T("上一页"),
					NextLabel: apptext.T("下一页"), TestID: "recent-pages", OnChange: func(next int) { a.recentPage.Set(next) }}}})
		}
		return core.View{TestID: "recent-list", Style: core.Style{Gap: 2}, Children: children}
	})
}

// recentRow is one recent session: its title, where it belongs and when it
// last changed. Picking it opens the conversation.
func (a *app) recentRow(s *session, colors ui.Colors) core.Node {
	meta := projectLabel(s.WS)
	if ws := a.workspaceFor(s.Target, s.WS); ws != nil && ws.Chat {
		meta = apptext.T("聊天")
	}
	if updated := s.updated.Get(); !updated.IsZero() {
		meta += " · " + viewkit.WhenText(updated, a.cx.Now())
	}
	title := s.title.Get()
	return core.View{
		OnPress: func(core.PressEvent) { a.selectSession(s) },
		Role:    core.RoleButton, Label: title, TestID: "recent-" + s.ID,
		Selected: func() bool { return a.activeID.Get() == s.ID },
		StyleFunc: func() core.Style {
			st := core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8,
				MinHeight: core.Pt(40), Padding: core.Symmetric(6, 8), CornerRadius: 7,
				Hover: &core.Style{Background: colors.Hover()}, Active: &core.Style{Background: colors.Pressed()}}
			if a.activeID.Get() == s.ID {
				st.Background = colors.Pressed()
			}
			return st
		},
		Children: []core.Node{
			core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
				core.Text{Content: title, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FontSize: 13, LineHeight: 18}, StyleFunc: ui.Colored(colors.Text)},
				core.Text{Content: meta, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FontSize: 11, LineHeight: 15}, StyleFunc: ui.Colored(colors.Faint)},
			}},
			core.Show{When: func() bool { return s.hasAgent() }, Then: func(*core.Scope) core.Node {
				return core.View{StyleFunc: func() core.Style { return statusDotStyle(colors, s) }}
			}},
		},
	}
}
