package client

// The phone's review screen: a project's pull requests and issues, one
// item's conversation, and the same actions the desktop pane offers —
// comment, merge, close or reopen, and hand it to a session on the
// desktop to evaluate. The desktop runs gh and owns the credential; this
// file only asks it to.

import (
	"fmt"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// msTime turns a Unix millisecond count the desktop sends into a time.
func msTime(ms int64) time.Time {
	if ms <= 0 {
		return time.Time{}
	}
	return time.UnixMilli(ms)
}

// reviewProjectFor is the project the review screen reads: the open
// session's, or the first one the desktop lists.
func (a *mobileApp) reviewProjectFor() (string, string) {
	if path, name := a.projectOf(a.active.GetUntracked()); path != "" {
		return path, name
	}
	for _, p := range a.state.Get().Projects {
		return p.Path, p.Name
	}
	return "", ""
}

// openReview shows the project's pull requests.
func (a *mobileApp) openReview() {
	path, name := a.reviewProjectFor()
	if path == "" {
		a.flash(apptext.T("先选一个项目"))
		return
	}
	a.openDrawer(false)
	a.closeReview()
	a.reviewProject.Set(path)
	a.reviewName.Set(name)
	a.reviewKind.Set("pr")
	a.reviewFilter.Set("open")
	a.reviewQuery.Set("")
	a.reviewItems.Set(nil)
	a.reviewErr.Set("")
	a.reviewMissing.Set(false)
	a.reviewDetailOpen.Set(false)
	a.reviewOpen.Set(true)
	a.loadReview()
}

// Closing a project also invalidates its detail actions and patch reads.
func (a *mobileApp) closeReview() {
	a.reviewSeq++
	a.closeReviewDetail()
	a.reviewOpen.Set(false)
	a.reviewProject.Set("")
	a.reviewName.Set("")
	a.reviewItems.Set(nil)
	a.reviewBusy.Set(false)
	a.reviewErr.Set("")
	a.reviewMissing.Set(false)
}

func (a *mobileApp) closeReviewDetail() {
	a.reviewDetailSeq++
	a.reviewDetailOpen.Set(false)
	a.reviewDetail.Set(remotewire.ReviewDetail{})
	a.reviewDetailBusy.Set(false)
	a.reviewDetailErr.Set("")
	a.reviewComment.Set("")
	a.reviewPending.Set("")
	a.reviewSending.Set(false)
	a.reviewPatchOpen.Set(false)
	a.reviewPatch.Set("")
	a.reviewPatchErr.Set("")
	a.reviewPatchBusy.Set(false)
}

func (a *mobileApp) reviewDetailCurrent(client *remoteClient, visit int) bool {
	return a.client == client && a.reviewDetailSeq == visit && a.reviewDetailOpen.GetUntracked()
}

// loadReview reads the list the screen is showing.
func (a *mobileApp) loadReview() {
	client := a.client
	project := a.reviewProject.GetUntracked()
	if client == nil || project == "" {
		return
	}
	kind, filter, query := a.reviewKind.GetUntracked(), a.reviewFilter.GetUntracked(), strings.TrimSpace(a.reviewQuery.GetUntracked())
	a.reviewBusy.Set(true)
	a.reviewErr.Set("")
	a.reviewListSeq++
	visit, request := a.reviewSeq, a.reviewListSeq
	go func() {
		list, err := client.review(project, kind, filter, query)
		a.cx.Post(func() {
			if a.client != client || a.reviewSeq != visit || a.reviewListSeq != request || !a.reviewOpen.GetUntracked() {
				return
			}
			a.reviewBusy.Set(false)
			if err != nil {
				a.reviewErr.Set(remoteErrorText(err))
				return
			}
			a.reviewMissing.Set(list.Missing)
			a.reviewErr.Set(list.Error)
			a.reviewItems.Set(list.Items)
		})
	}()
}

// setReviewKind switches between pull requests and issues.
func (a *mobileApp) setReviewKind(kind string) {
	if a.reviewKind.GetUntracked() == kind {
		return
	}
	a.reviewKind.Set(kind)
	a.reviewItems.Set(nil)
	a.loadReview()
}

// setReviewFilter switches the state filter.
func (a *mobileApp) setReviewFilter(filter string) {
	if a.reviewFilter.GetUntracked() == filter {
		return
	}
	a.reviewFilter.Set(filter)
	a.reviewItems.Set(nil)
	a.loadReview()
}

// openReviewDetail reads one item and shows its page.
func (a *mobileApp) openReviewDetail(item remotewire.ReviewItem) {
	client := a.client
	project := a.reviewProject.GetUntracked()
	if client == nil || project == "" {
		return
	}
	a.closeReviewDetail()
	a.reviewDetail.Set(remotewire.ReviewDetail{Item: item})
	a.reviewDetailOpen.Set(true)
	a.readReviewDetail(client, project, item)
}

func (a *mobileApp) readReviewDetail(client *remoteClient, project string, item remotewire.ReviewItem) {
	a.reviewDetailSeq++
	a.reviewDetailErr.Set("")
	a.reviewDetailBusy.Set(true)
	kind, number := item.Kind, item.Number
	visit := a.reviewDetailSeq
	go func() {
		detail, err := client.reviewDetail(project, kind, number)
		a.cx.Post(func() {
			if !a.reviewDetailCurrent(client, visit) {
				return
			}
			a.reviewDetailBusy.Set(false)
			if err != nil {
				a.reviewDetailErr.Set(remoteErrorText(err))
				return
			}
			a.reviewDetail.Set(detail)
		})
	}()
}

// refreshReviewDetail rereads the open item.
func (a *mobileApp) refreshReviewDetail() {
	detail := a.reviewDetail.GetUntracked()
	if detail.Item.Number == 0 || a.client == nil || !a.reviewDetailOpen.GetUntracked() {
		return
	}
	a.readReviewDetail(a.client, a.reviewProject.GetUntracked(), detail.Item)
}

// sendReviewComment posts the comment box on the open item.
func (a *mobileApp) sendReviewComment() {
	client := a.client
	project := a.reviewProject.GetUntracked()
	detail := a.reviewDetail.GetUntracked()
	draft := a.reviewComment.GetUntracked()
	body := strings.TrimSpace(draft)
	if client == nil || project == "" || detail.Item.Number == 0 || body == "" || a.reviewSending.GetUntracked() {
		return
	}
	a.reviewSending.Set(true)
	number, kind := detail.Item.Number, detail.Item.Kind
	visit := a.reviewDetailSeq
	go func() {
		err := client.reviewWrite(project, kind, number, "comment", body, "")
		a.cx.Post(func() {
			if !a.reviewDetailCurrent(client, visit) {
				return
			}
			a.reviewSending.Set(false)
			if err != nil {
				a.flash(remoteErrorText(err))
				return
			}
			if a.reviewComment.GetUntracked() == draft {
				a.reviewComment.Set("")
			}
			a.flash(apptext.T("评论已发出"))
			a.refreshReviewDetail()
			a.loadReview()
		})
	}()
}

// reviewConfirm asks for the next write on the open item.
func (a *mobileApp) reviewConfirm(action string) {
	a.reviewPending.Set(action)
}

// runReviewPending performs the write the confirm bar asked about.
func (a *mobileApp) runReviewPending() {
	client := a.client
	project := a.reviewProject.GetUntracked()
	detail := a.reviewDetail.GetUntracked()
	pending := a.reviewPending.GetUntracked()
	if client == nil || project == "" || detail.Item.Number == 0 || pending == "" || a.reviewSending.GetUntracked() {
		return
	}
	draft := a.reviewComment.GetUntracked()
	action, method, body := pending, "", ""
	switch {
	case strings.HasPrefix(pending, "merge:"):
		action, method = "merge", strings.TrimPrefix(pending, "merge:")
	case strings.HasPrefix(pending, "review:"):
		action, method, body = "review", strings.TrimPrefix(pending, "review:"), strings.TrimSpace(draft)
	}
	a.reviewPending.Set("")
	a.reviewSending.Set(true)
	number, kind := detail.Item.Number, detail.Item.Kind
	visit := a.reviewDetailSeq
	go func() {
		err := client.reviewWrite(project, kind, number, action, body, method)
		a.cx.Post(func() {
			if !a.reviewDetailCurrent(client, visit) {
				return
			}
			a.reviewSending.Set(false)
			if err != nil {
				a.flash(remoteErrorText(err))
				return
			}
			switch action {
			case "merge":
				a.flash(apptext.T("已合并"))
			case "close":
				a.flash(apptext.T("已关闭"))
			case "review":
				a.flash(apptext.T("评审已提交"))
				if a.reviewComment.GetUntracked() == draft {
					a.reviewComment.Set("")
				}
			default:
				a.flash(apptext.T("已重新打开"))
			}
			a.refreshReviewDetail()
			a.loadReview()
		})
	}()
}

// evaluateReview asks the desktop to hand the item to a session, then
// opens that session so the answer shows where it lands.
func (a *mobileApp) evaluateReview() {
	client := a.client
	project := a.reviewProject.GetUntracked()
	detail := a.reviewDetail.GetUntracked()
	if client == nil || project == "" || detail.Item.Number == 0 || a.reviewSending.GetUntracked() {
		return
	}
	a.reviewSending.Set(true)
	number, kind, title := detail.Item.Number, detail.Item.Kind, detail.Item.Title
	visit := a.reviewDetailSeq
	go func() {
		id, err := client.reviewEvaluate(project, kind, number)
		a.cx.Post(func() {
			if !a.reviewDetailCurrent(client, visit) {
				return
			}
			a.reviewSending.Set(false)
			if err != nil {
				a.flash(remoteErrorText(err))
				return
			}
			a.closeReview()
			a.openSession(id, fmt.Sprintf("#%d %s", number, title))
			a.refreshState()
		})
	}()
}

// openReviewPatch reads the open pull request's diff.
func (a *mobileApp) openReviewPatch() {
	client := a.client
	project := a.reviewProject.GetUntracked()
	detail := a.reviewDetail.GetUntracked()
	if client == nil || project == "" || detail.Item.Number == 0 {
		return
	}
	a.reviewPatch.Set("")
	a.reviewPatchErr.Set("")
	a.reviewPatchBusy.Set(true)
	a.reviewPatchOpen.Set(true)
	number := detail.Item.Number
	a.reviewPatchSeq++
	visit, patchVisit := a.reviewDetailSeq, a.reviewPatchSeq
	go func() {
		patch, err := client.reviewDiff(project, number)
		a.cx.Post(func() {
			if !a.reviewDetailCurrent(client, visit) || a.reviewPatchSeq != patchVisit || !a.reviewPatchOpen.GetUntracked() {
				return
			}
			a.reviewPatchBusy.Set(false)
			if err != nil {
				a.reviewPatchErr.Set(remoteErrorText(err))
				return
			}
			a.reviewPatch.Set(patch)
		})
	}()
}

// reviewPatchSheet shows the pull request's whole diff.
func (a *mobileApp) reviewPatchSheet() core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		title := apptext.T("补丁")
		if detail := a.reviewDetail.Get(); detail.Item.Number > 0 {
			title = fmt.Sprintf("#%d", detail.Item.Number)
		}
		var body core.Node
		switch {
		case a.reviewPatchBusy.Get():
			body = core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Padding: core.All(16)}, Children: []core.Node{
				ui.Spinner{Size: 12}, ui.Text(apptext.T("正在读取补丁…"), 12, ui.Regular, colors.Muted)}}
		case a.reviewPatchErr.Get() != "":
			body = core.View{Style: core.Style{Padding: core.All(16)}, Children: []core.Node{
				ui.Text(a.reviewPatchErr.Get(), 12, ui.Regular, colors.Danger)}}
		case strings.TrimSpace(a.reviewPatch.Get()) == "":
			body = core.View{Style: core.Style{Padding: core.All(16)}, Children: []core.Node{
				ui.Text(apptext.T("没有可显示的差异"), 12, ui.Regular, colors.Faint)}}
		default:
			body = patchBody(func() string { return a.reviewPatch.Get() }, "mobile-review-patch-body", 430)
		}
		return ui.Dialog{
			Open:         a.reviewPatchOpen.Get,
			OnOpenChange: func(open bool, _ base.Reason) { a.reviewPatchOpen.Set(open) },
			Title:        title,
			TestID:       "mobile-review-patch",
			Style:        core.Style{Width: core.Pct(100), MaxWidth: patchSheetWidth(cx)},
			Children:     []core.Node{body},
			Footer: []core.Node{
				ui.Button{Text: apptext.T("关闭"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
					OnPress: func() { a.reviewPatchOpen.Set(false) }},
			},
		}
	})
}

// reviewSheet lists the project's pull requests and issues.
func (a *mobileApp) reviewSheet() core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		kind := a.reviewKind.Get()
		var rows []core.Node
		switch {
		case a.reviewMissing.Get():
			rows = append(rows, a.reviewNote(colors, apptext.T("这台机器上没有 GitHub CLI"),
				apptext.T("装好 gh 并在终端运行 gh auth login，评审面板就会列出项目里的拉取请求与议题。")))
		case a.reviewErr.Get() != "":
			rows = append(rows, a.reviewNote(colors, apptext.T("读不到 GitHub"), a.reviewErr.Get()))
		case a.reviewBusy.Get() && len(a.reviewItems.Get()) == 0:
			rows = append(rows, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Padding: core.All(12)},
				Children: []core.Node{ui.Spinner{Size: 12}, ui.Text(apptext.T("正在读取…"), 12, ui.Regular, colors.Muted)}})
		case len(a.reviewItems.Get()) == 0:
			rows = append(rows, a.reviewNote(colors, apptext.T("没有符合条件的条目"), apptext.T("换一个状态筛选，或清空搜索再试。")))
		default:
			for _, item := range a.reviewItems.Get() {
				rows = append(rows, a.reviewRow(colors, item))
			}
		}
		return sheetFrame(cx, sheetSpec{
			title: apptext.T("评审") + " · " + a.reviewName.Get(), testID: "mobile-review", width: 560,
			open: a.reviewOpen.Get, close: a.closeReview,
			body: []core.Node{core.View{Style: core.Style{Gap: 8}, Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, Gap: 6, Wrap: core.Wrap}, Children: []core.Node{
					a.reviewChip(colors, "pr", "拉取请求", kind == "pr", func() { a.setReviewKind("pr") }, "mobile-review-kind-pr"),
					a.reviewChip(colors, "issue", "议题", kind == "issue", func() { a.setReviewKind("issue") }, "mobile-review-kind-issue"),
					core.View{Style: core.Style{Width: core.Pt(6)}},
					a.reviewFilterChip(colors, "open", "打开"),
					a.reviewFilterChip(colors, "closed", "已关闭"),
					a.reviewFilterChip(colors, "all", "全部"),
				}},
				core.Input{Value: a.reviewQuery.Get, OnChange: a.reviewQuery.Set, OnSubmit: func(string) { a.loadReview() },
					Placeholder: apptext.T("搜索标题、编号或标签"), Label: apptext.T("搜索"),
					TestID: "mobile-review-search",
					Style:  core.Style{Height: core.Pt(34), Padding: core.Symmetric(0, 9), FontSize: 12.5, Color: colors.Text()},
					StyleFunc: func() core.Style {
						return core.Style{Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(), CornerRadius: 8,
							PlaceholderColor: colors.Faint(), CaretColor: colors.Text(), SelectionColor: colors.Now().Selection}
					}},
				a.scrollStashFor("reviewSheet:1").Bind(cx, core.Scroll{Style: core.Style{MaxHeight: core.Pt(420)}, Children: []core.Node{
					core.View{Style: core.Style{Gap: 2, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: rows}}}),
			}}},
			footer: []core.Node{
				ui.Button{Text: apptext.T("刷新"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: a.loadReview},
				ui.Button{Text: apptext.T("关闭"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: a.closeReview},
			},
		})
	})
}

// reviewRow is one pull request or issue.
func (a *mobileApp) reviewRow(colors ui.Colors, item remotewire.ReviewItem) core.Node {
	marks := []core.Node{a.reviewCheckMark(colors, item.Checks)}
	if item.Kind == "pr" && (item.Adds > 0 || item.Deletes > 0) {
		marks = append(marks, ui.Text(fmt.Sprintf("+%d", item.Adds), 10, ui.Medium, colors.Up),
			ui.Text(fmt.Sprintf("-%d", item.Deletes), 10, ui.Medium, colors.Danger))
	}
	meta := item.Author
	if item.Kind == "pr" && item.Branch != "" {
		meta += " · " + item.Branch
	}
	return core.View{OnPress: func(core.PressEvent) { a.openReviewDetail(item) }, Role: core.RoleButton,
		Label: fmt.Sprintf("#%d %s", item.Number, item.Title), TestID: fmt.Sprintf("mobile-review-row-%d", item.Number),
		StyleFunc: func() core.Style {
			return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, MinHeight: core.Pt(48),
				Padding: core.Symmetric(5, 4), CornerRadius: 8, Active: &core.Style{Background: colors.Pressed()}}
		}, Children: []core.Node{
			ui.Icon(a.reviewIcon(item), 14, func() core.Color { return a.reviewColor(colors, item) }),
			core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 5}, Children: []core.Node{
					ui.Text("#"+fmt.Sprint(item.Number), 11, ui.Medium, colors.Faint),
					core.Text{Content: item.Title, MaxLines: 2, EllipsizeMode: core.EllipsizeTail,
						Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 12.5}, StyleFunc: ui.Colored(colors.Text)},
				}},
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 5}, Children: append([]core.Node{
					core.Text{Content: meta, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
						Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 10.5}, StyleFunc: ui.Colored(colors.Faint)},
				}, marks...)},
			}},
			ui.Icon(lucide.ChevronRight, 13, colors.Faint),
		}}
}

// reviewNote is one explanation row in a sheet.
func (a *mobileApp) reviewNote(colors ui.Colors, title, note string) core.Node {
	return core.View{Style: core.Style{Gap: 4, Padding: core.All(10)}, Children: []core.Node{
		ui.Text(title, 12.5, ui.Medium, colors.Muted),
		core.Text{Content: note, MaxLines: 4, Style: core.Style{FontSize: 11, LineHeight: 16}, StyleFunc: ui.Colored(colors.Faint)},
	}}
}

// reviewChip is one of the sheet's kind tabs.
func (a *mobileApp) reviewChip(colors ui.Colors, kind, label string, on bool, press func(), testID string) core.Node {
	return core.View{OnPress: func(core.PressEvent) { press() }, Role: core.RoleTab, Label: apptext.T(label), TestID: testID,
		StyleFunc: func() core.Style {
			st := core.Style{Height: core.Pt(30), Padding: core.Symmetric(0, 11), CornerRadius: 8, JustifyContent: core.JustifyCenter,
				AlignItems: core.AlignCenter, Active: &core.Style{Background: colors.Pressed()}}
			if on {
				st.Background = colors.Surface()
				st.BorderWidth = 1
				st.BorderColor = colors.Border()
			}
			return st
		}, Children: []core.Node{ui.Text(apptext.T(label), 12, ui.Medium, func() core.Color {
			if on {
				return colors.Text()
			}
			return colors.Muted()
		})}}
}

// reviewFilterChip is one of the sheet's state filters.
func (a *mobileApp) reviewFilterChip(colors ui.Colors, value, label string) core.Node {
	on := func() bool { return a.reviewFilter.Get() == value }
	return core.View{OnPress: func(core.PressEvent) { a.setReviewFilter(value) }, Role: core.RoleButton,
		Label: apptext.T(label), TestID: "mobile-review-filter-" + value,
		StyleFunc: func() core.Style {
			st := core.Style{Height: core.Pt(30), Padding: core.Symmetric(0, 9), CornerRadius: 8, JustifyContent: core.JustifyCenter,
				AlignItems: core.AlignCenter, Active: &core.Style{Background: colors.Pressed()}}
			if on() {
				st.Background = colors.Inset()
			}
			return st
		}, Children: []core.Node{ui.Text(apptext.T(label), 11.5, ui.Medium, func() core.Color {
			if on() {
				return colors.Text()
			}
			return colors.Muted()
		})}}
}

// reviewCheckMark is a check summary as one glyph.
func (a *mobileApp) reviewCheckMark(colors ui.Colors, state string) core.Node {
	var tint core.Color
	switch state {
	case viewkit.CheckPass:
		tint = colors.Up()
	case viewkit.CheckFail:
		tint = colors.Danger()
	default:
		tint = colors.Warn()
	}
	return ui.Icon(viewkit.ReviewCheckGlyph(state), 12, func() core.Color { return tint })
}

// reviewIcon is an item's kind and state in one glyph.
func (a *mobileApp) reviewIcon(item remotewire.ReviewItem) func() *core.SVG {
	return viewkit.ReviewGlyph(item.State, item.Kind == "pr")
}

// reviewColor colors an item's glyph.
func (a *mobileApp) reviewColor(colors ui.Colors, item remotewire.ReviewItem) core.Color {
	return viewkit.ReviewGlyphColor(colors, item.State, item.Checks == viewkit.CheckFail)
}

// reviewStateLabel is an item's state in words.
func (a *mobileApp) reviewStateLabel(item remotewire.ReviewItem) string {
	switch item.State {
	case "MERGED":
		return apptext.T("已合并")
	case "CLOSED":
		return apptext.T("已关闭")
	}
	if item.Draft {
		return apptext.T("草稿")
	}
	return apptext.T("打开")
}
