package client

import (
	"fmt"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// reviewDetailSheet is one item's page.
func (a *mobileApp) reviewDetailSheet() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		comment := core.NewHolder(cx, func(*core.Scope) core.Node {
			return core.Input{
				Value: a.reviewComment.Get, OnChange: a.reviewComment.Set, Multiline: true,
				PlaceholderFunc: func() string { a.language.Get(); return apptext.T("写评论…") },
				LabelFunc:       func() string { a.language.Get(); return apptext.T("评论") },
				TestID:          "mobile-review-comment",
				Style:           core.Style{MinHeight: core.Pt(60), MaxHeight: core.Pt(140), Padding: core.Symmetric(7, 9), FontSize: 12.5},
				StyleFunc: func() core.Style {
					return core.Style{Color: colors.Text(), Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(), CornerRadius: 8,
						PlaceholderColor: colors.Faint(), CaretColor: colors.Text(), SelectionColor: colors.Now().Selection}
				},
			}
		})
		return core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			detail := a.reviewDetail.Get()
			item := detail.Item
			var body []core.Node
			switch {
			case a.reviewDetailErr.Get() != "" && len(detail.Comments) == 0 && detail.Body == "":
				body = append(body, a.reviewNote(colors, apptext.T("读不到这一条"), a.reviewDetailErr.Get()))
			case detail.Body == "" && len(detail.Comments) == 0 && len(detail.Checks) == 0 && a.reviewDetailBusy.Get():
				body = append(body, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Padding: core.All(12)},
					Children: []core.Node{ui.Spinner{Size: 12}, ui.Text(apptext.T("正在读取详情…"), 12, ui.Regular, colors.Muted)}})
			default:
				body = append(body, a.reviewDetailBody(colors, detail, comment.Place())...)
			}
			return ui.Dialog{
				Open: a.reviewDetailOpen.Get,
				OnOpenChange: func(open bool, _ base.Reason) {
					if !open {
						a.closeReviewDetail()
					}
				},
				Title:  fmt.Sprintf("#%d", item.Number),
				TestID: "mobile-review-detail",
				Style:  core.Style{Width: core.Pct(100), MaxWidth: core.Pt(620)},
				Children: []core.Node{
					core.Show{When: a.reviewSending.Get, Then: func(*core.Scope) core.Node {
						label := apptext.T("进行中")
						return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
							viewkit.ActivityIndicator(viewkit.PanelDetailIconSize, func() string { return label }, "mobile-review-progress", nil),
							ui.Text(label, viewkit.PanelCaptionSize, ui.Regular, colors.Muted),
						}}
					}},
					core.Scroll{TestID: "mobile-review-detail-scroll",
						Style:    core.Style{MaxHeight: core.Pt(480), MinHeight: core.Pt(0), FlexShrink: 1},
						Children: []core.Node{core.View{Style: core.Style{Gap: 8, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: body}},
					},
				},
				Footer: a.reviewDetailFooter(colors, detail),
			}
		})
	})
}

// reviewDetailBody is the item's conversation and actions.
func (a *mobileApp) reviewDetailBody(colors ui.Colors, detail remotewire.ReviewDetail, comment core.Node) []core.Node {
	item := detail.Item
	out := []core.Node{
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
			ui.Icon(a.reviewIcon(item), 14, func() core.Color { return a.reviewColor(colors, item) }),
			ui.Text("#"+fmt.Sprint(item.Number), 11.5, ui.Medium, colors.Faint),
			core.Text{Content: a.reviewStateLabel(item), MaxLines: 1, Style: core.Style{FontSize: 10.5}, StyleFunc: ui.Colored(colors.Muted)},
		}},
		core.Text{Content: item.Title, Style: core.Style{FontSize: 15, FontWeight: ui.Semibold, LineHeight: 21}, StyleFunc: ui.Colored(colors.Text)},
	}
	meta := item.Author
	if item.Branch != "" {
		meta += " · " + item.Branch
		if item.Base != "" {
			meta += " → " + item.Base
		}
	}
	out = append(out, core.Text{Content: meta, MaxLines: 2, Style: core.Style{FontSize: 10.5}, StyleFunc: ui.Colored(colors.Faint)})
	if detail.Body != "" {
		out = append(out, viewkit.MarkdownSized(detail.Body, func() bool { return false }, false, 12.5, 19, core.Style{}))
	}
	if len(detail.Checks) > 0 {
		checkRows := make([]core.Node, 0, len(detail.Checks))
		for _, c := range detail.Checks {
			check := c
			checkRows = append(checkRows, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
				a.reviewCheckMark(colors, check.State),
				core.Text{Content: check.Name, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
			}})
		}
		out = append(out, core.View{Style: core.Style{Gap: 4, Padding: core.Symmetric(8, 0)}, Children: checkRows})
	}
	if len(detail.Files) > 0 {
		fileRows := make([]core.Node, 0, len(detail.Files))
		shown := detail.Files
		if len(shown) > 30 {
			shown = shown[:30]
		}
		for _, f := range shown {
			fileRows = append(fileRows, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
				core.Text{Content: f.Path, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
					Style:     core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontFamily: viewkit.MonoFont(), FontSize: 10.5},
					StyleFunc: ui.Colored(colors.Faint)},
				ui.Text(fmt.Sprintf("+%d", f.Adds), 9.5, ui.Medium, colors.Up),
				ui.Text(fmt.Sprintf("-%d", f.Deletes), 9.5, ui.Medium, colors.Danger),
			}})
		}
		if item.Kind == "pr" {
			fileRows = append([]core.Node{ui.Button{Text: apptext.T("查看补丁…"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				TestID: "mobile-review-patch", OnPress: a.openReviewPatch}}, fileRows...)
		}
		out = append(out, core.View{Style: core.Style{Gap: 3, Padding: core.Symmetric(8, 0)}, Children: fileRows})
	}
	for _, c := range detail.Comments {
		comment := c
		row := []core.Node{
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 5}, Children: []core.Node{
				ui.Text(comment.Author, 11, ui.Semibold, colors.Text),
				core.Text{Content: viewkit.WhenText(msTime(comment.At), a.cx.Now()), MaxLines: 1,
					Style: core.Style{FontSize: 10}, StyleFunc: ui.Colored(colors.Faint)},
			}},
		}
		if comment.Body != "" {
			row = append(row, viewkit.MarkdownSized(comment.Body, func() bool { return false }, false, 12, 18, core.Style{}))
		}
		out = append(out, core.View{Style: core.Style{Gap: 3, Padding: core.Edges{Top: 8, Bottom: 8},
			Borders: core.Edges{Top: 1}, BorderColors: core.EdgeColors{Top: colors.Line()}}, Children: row})
	}
	out = append(out, comment)
	if item.Kind == "pr" && item.State == "OPEN" {
		out = append(out, core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6}, Children: []core.Node{
			ui.Button{Text: apptext.T("批准…"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "mobile-review-approve",
				Disabled: func() bool { return a.reviewSending.Get() }, OnPress: func() { a.reviewConfirm("review:approve") }},
			ui.Button{Text: apptext.T("请求修改…"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "mobile-review-changes",
				Disabled: func() bool { return a.reviewSending.Get() }, OnPress: func() { a.reviewConfirm("review:request-changes") }},
			ui.Button{Text: apptext.T("只评论…"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "mobile-review-verdict-comment",
				Disabled: func() bool { return a.reviewSending.Get() }, OnPress: func() { a.reviewConfirm("review:comment") }},
		}})
	}
	if pending := a.reviewPending.Get(); pending != "" {
		out = append(out, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6,
			Padding: core.Symmetric(8, 10), CornerRadius: 8, Background: colors.Inset()}, Children: []core.Node{
			core.Text{Content: a.reviewPendingText(pending), MaxLines: 2,
				Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 11}, StyleFunc: ui.Colored(colors.Text)},
			ui.Button{Text: apptext.T("确定"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "mobile-review-confirm",
				Disabled: func() bool { return a.reviewSending.Get() }, OnPress: a.runReviewPending},
			ui.Button{Text: apptext.T("取消"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				OnPress: func() { a.reviewPending.Set("") }},
		}})
	}
	return out
}

// reviewDetailFooter is the item's actions.
func (a *mobileApp) reviewDetailFooter(colors ui.Colors, detail remotewire.ReviewDetail) []core.Node {
	item := detail.Item
	busy := func() bool { return a.reviewSending.Get() }
	out := []core.Node{
		ui.Button{Text: apptext.T("发表评论"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "mobile-review-send",
			Disabled: func() bool {
				return busy() || strings.TrimSpace(a.reviewComment.Get()) == ""
			}, OnPress: a.sendReviewComment},
		ui.Button{Text: apptext.T("AI 评估"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
			Disabled: busy, TestID: "mobile-review-evaluate", OnPress: a.evaluateReview},
	}
	if item.Kind == "pr" && item.State == "OPEN" {
		out = append(out, ui.Button{Text: apptext.T("合并…"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
			Disabled: busy, TestID: "mobile-review-merge", OnPress: func() { a.reviewConfirm("merge:squash") }})
	}
	label := apptext.T("关闭")
	if item.State != "OPEN" {
		label = apptext.T("重新打开")
	}
	out = append(out, ui.Button{Text: label, Variant: ui.ButtonGhost, Size: ui.SizeSmall, Disabled: busy,
		OnPress: func() {
			if item.State == "OPEN" {
				a.reviewConfirm("close")
				return
			}
			a.reviewConfirm("reopen")
		}})
	return out
}

// reviewPendingText says what the confirm bar will do.
func (a *mobileApp) reviewPendingText(pending string) string {
	switch pending {
	case "close":
		return apptext.T("关闭之后仍可以在 GitHub 上重新打开，确定吗？")
	case "reopen":
		return apptext.T("会重新打开这一条，确定吗？")
	case "merge:squash":
		return apptext.T("以压缩合并的方式合入目标分支，之后对所有人可见。需要其他合并方式请在电脑上操作。")
	case "review:approve":
		return apptext.T("批准这个拉取请求；评论框里的文字会一起提交。")
	case "review:request-changes":
		return apptext.T("提交「请求修改」；评论框里的文字会一起提交，所以先写说明。")
	case "review:comment":
		return apptext.T("只留评论，不改变批准状态；评论框里的文字会一起提交。")
	}
	return apptext.T("确定要这么做吗？")
}
