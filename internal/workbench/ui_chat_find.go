//go:build !js && !android && !ios

package workbench

// Finding a turn in the open conversation: a floating field over the
// transcript that keeps only the turns whose text matches.

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// findQuery is the text the transcript is filtered by, empty when the
// find bar is closed.
func (a *app) findQuery() string {
	if !a.chatFindOpen.Get() {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(a.chatFindText.Get()))
}

// openChatFind shows the find bar, or closes it when it is open.
func (a *app) openChatFind() {
	if a.active() == nil {
		return
	}
	if a.chatFindOpen.GetUntracked() {
		a.closeChatFind()
		return
	}
	a.chatFindOpen.Set(true)
	a.chatSearch.SetRevealMargin(core.Edges{Top: 48, Bottom: 12})
	a.chatSearch.Open()
}

// closeChatFind hides the find bar and stops highlighting.
func (a *app) closeChatFind() {
	a.chatFindOpen.Set(false)
	a.chatFindText.Set("")
	a.chatSearch.SetQuery("")
	a.chatSearch.Close()
}

// setChatFind filters the transcript and highlights the matches in it.
func (a *app) setChatFind(q string) {
	if s := a.active(); s != nil {
		s.findTurn = ""
	}
	a.chatFindText.Set(q)
	a.chatSearch.SetQuery(strings.TrimSpace(q))
}

// stepChatFind visits every matching turn without mounting the whole history.
// Within a turn the text finder still owns the individual highlighted matches.
func (a *app) stepChatFind(s *session, by int) {
	query := a.findQuery()
	if query == "" || s == nil {
		return
	}
	count, at := a.chatSearch.Count(), a.chatSearch.Selected()
	if count > 0 && ((by > 0 && at < count) || (by < 0 && at > 1)) {
		if by > 0 {
			a.chatSearch.Next()
		} else {
			a.chatSearch.Previous()
		}
		return
	}
	var ids []string
	selected := 0
	for _, t := range s.turns.GetUntracked() {
		if turnMatches(t, query) {
			if t.ID == s.findTurn {
				selected = len(ids)
			}
			ids = append(ids, t.ID)
		}
	}
	if len(ids) == 0 {
		return
	}
	if len(ids) == 1 {
		if by > 0 {
			a.chatSearch.Next()
		} else {
			a.chatSearch.Previous()
		}
		return
	}
	s.findTurn = ids[(selected+by+len(ids))%len(ids)]
	s.findBack = by < 0
	s.uiSeq.Update(func(n int) int { return n + 1 })
	s.conversation.following.Set(false)
	s.conversation.Scroll().ScrollTo(core.Point{}, false)
}

// turnMatches reports whether a turn's text holds the query.
func turnMatches(t turn, q string) bool {
	if q == "" {
		return true
	}
	holds := func(s string) bool { return strings.Contains(strings.ToLower(s), q) }
	if holds(t.Prompt) || holds(t.Final) || holds(t.Err) {
		return true
	}
	for _, st := range t.Steps {
		if holds(st.Text) || holds(st.Thinking) {
			return true
		}
		for _, tr := range st.Tools {
			if holds(tr.Detail) || holds(tr.Output) {
				return true
			}
		}
	}
	return false
}

// chatFindBar floats over the transcript with the query and its count.
func (a *app) chatFindBar(s *session) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		input := core.NewHolder(cx, func(*core.Scope) core.Node {
			return core.Input{Value: a.chatFindText.Get, OnChange: a.setChatFind, OnSubmit: func(string) { a.stepChatFind(s, 1) },
				Placeholder: apptext.T("在会话里查找…"), Label: apptext.T("在会话里查找"), TestID: "chat-find-input", AutoFocus: true,
				Style: core.Style{Width: core.Pt(170), Height: core.Pt(26), Padding: core.Symmetric(0, 6), CornerRadius: 6,
					FontSize: 11.5},
				StyleFunc: func() core.Style { return core.Style{Color: colors.Text(), Background: colors.Field()} }}
		})
		return core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			q := strings.ToLower(strings.TrimSpace(a.chatFindText.Get()))
			matched := 0
			if q != "" {
				for _, t := range s.turns.Get() {
					if turnMatches(t, q) {
						matched++
					}
				}
			}
			count := apptext.T("%d 条匹配", matched)
			if q == "" {
				count = apptext.T("输入关键词筛选对话")
			}
			hits := a.chatSearch.Count()
			return core.View{TestID: "chat-find", Style: core.Style{Position: core.Absolute, Top: core.Pt(10), Right: core.Pt(24),
				Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, Padding: core.Symmetric(4, 8), CornerRadius: 9,
				Background: colors.Surface(), BorderWidth: 1, BorderColor: colors.Border()},
				Children: []core.Node{
					ui.Icon(lucide.Search, 12, colors.Faint),
					input.Place(),
					core.Text{Content: count, MaxLines: 1, TestID: "chat-find-count",
						Style: core.Style{MinWidth: core.Pt(56), FontSize: 10}, StyleFunc: ui.Colored(colors.Muted)},
					core.Show{When: func() bool { return q != "" && matched > 0 }, Then: func(cx *core.Scope) core.Node {
						return core.Group{
							ui.Text(apptext.T("%d 处", hits), 10, ui.Regular, colors.Faint),
							hintOf(func() string { return apptext.T("上一处") }, ui.IconButton{Icon: lucide.ChevronUp, Label: apptext.T("上一处"), Size: 20, IconSize: 10, TestID: "chat-find-prev",
								OnPress: func() { a.stepChatFind(s, -1) }}),
							hintOf(func() string { return apptext.T("下一处") }, ui.IconButton{Icon: lucide.ChevronDown, Label: apptext.T("下一处"), Size: 20, IconSize: 10, TestID: "chat-find-next",
								OnPress: func() { a.stepChatFind(s, 1) }}),
						}
					}},
					hintOf(func() string { return apptext.T("关闭查找") }, ui.IconButton{Icon: lucide.X, Label: apptext.T("关闭查找"), Size: 22, IconSize: 11, TestID: "chat-find-close",
						OnPress: a.closeChatFind}),
				}}
		})
	})
}
