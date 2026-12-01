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

func (a *app) favoriteManagementDetail(cx *core.Scope, e favoriteEntry, view func()) core.Node {
	colors := ui.ColorsOf(cx)
	title := e.SessionTitle
	if strings.TrimSpace(title) == "" {
		title = favoriteKindLabel(e.Kind)
	}
	var content []core.Node
	if e.Prompt != "" {
		content = append(content, managementPanel(cx, "favorite-prompt", core.Style{Padding: core.All(12), Gap: 8, FlexShrink: 0},
			ui.Text(apptext.T("提示词"), viewkit.PanelCaptionSize, ui.Semibold, colors.Accent), resourceParagraph(cx, e.Prompt)))
	}
	content = append(content, favoriteBody(cx, e))
	return core.View{TestID: "favorite-detail-" + e.ID, Style: ui.FillRest, Children: []core.Node{
		core.View{StyleFunc: func() core.Style {
			return core.Style{Padding: core.All(viewkit.PanelInset), Gap: 10, MinWidth: core.Pt(0), FlexShrink: 0,
				Borders: core.Edges{Bottom: 1}, BorderColor: colors.Line()}
		}, Children: []core.Node{
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Wrap: core.Wrap}, Children: []core.Node{
				managementTag(cx, favoriteKindLabel(e.Kind), colors.Accent),
				ui.Text(favoriteWhen(e.CreatedAt), viewkit.PanelMicroSize, ui.Regular, colors.Muted),
			}},
			core.Text{Content: title, MaxLines: 2, EllipsizeMode: core.EllipsizeTail,
				Style: core.Style{FontSize: viewkit.PanelTitleSize, LineHeight: 22, FontWeight: ui.Semibold}, StyleFunc: ui.Colored(colors.Text)},
			core.Text{Content: a.favoriteSubtitle(e), MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
				Style: core.Style{FontSize: viewkit.PanelCaptionSize}, StyleFunc: ui.Colored(colors.Muted)},
			core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 8}, Children: []core.Node{
				core.Show{When: func() bool { return e.Kind == favoriteReply }, Then: func(*core.Scope) core.Node {
					return ui.Button{Text: apptext.T("查看详情"), Icon: lucide.BookOpen, Variant: ui.ButtonPrimary,
						TestID: "favorite-detail-view-" + e.ID, OnPress: view}
				}},
				ui.Button{Text: apptext.T("复制收藏"), Icon: lucide.Copy, Variant: ui.ButtonTinted, TestID: "favorite-detail-copy-" + e.ID,
					OnPress: func() { a.copyFavorite(e) }},
				ui.Button{Text: apptext.T("打开原会话"), Icon: lucide.ArrowUpRight, Variant: ui.ButtonTinted,
					TestID: "favorite-detail-open-" + e.ID, Disabled: func() bool { return e.SessionID == "" }, OnPress: func() { a.openFavorite(e) }},
			}},
		}},
		core.Scroll{TestID: "favorite-preview-scroll", Style: ui.FillRest, Children: []core.Node{
			core.View{Style: core.Style{Padding: core.All(viewkit.PanelInset), Gap: 16, MinWidth: core.Pt(0)}, Children: content},
		}},
	}}
}

func favoriteBody(cx *core.Scope, e favoriteEntry) core.Node {
	switch {
	case e.Kind == favoriteSession:
		return resourceEmpty(cx, apptext.T("会话"), apptext.T("会话引用：点开回到原对话。"))
	case strings.TrimSpace(e.Text) == "":
		return resourceParagraph(cx, apptext.T("这条收藏没有正文"))
	default:
		return viewkit.MarkdownSized(e.Text, nil, false, viewkit.PanelTextSize, viewkit.PanelLineHeight, core.Style{})
	}
}

func (a *app) favoriteReadDialog(entry func() favoriteEntry, open *core.Signal[bool]) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		close := func() { open.Set(false) }
		return ui.Dialog{
			TestID: "favorite-full-detail", Open: open.Get,
			TitleFunc:       func() string { a.langRev.Get(); return apptext.T("收藏内容") },
			DescriptionFunc: func() string { return viewkit.FirstLine(entry().SessionTitle, 100) },
			OnOpenChange: func(open bool, _ base.Reason) {
				if !open {
					close()
				}
			},
			StyleFunc: func() core.Style { return core.Style{Width: a.dialogWidth(viewkit.DialogWideWidth)} },
			Children: []core.Node{core.Show{When: open.Get, Then: func(cx *core.Scope) core.Node {
				return core.Scroll{TestID: "favorite-full-scroll",
					StyleFunc: func() core.Style {
						return core.Style{Height: dialogBodyHeight(cx, viewkit.DialogEditorHeight), MinHeight: core.Pt(0), FlexShrink: 1}
					}, Children: []core.Node{core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset}, MinWidth: core.Pt(0)},
						Children: []core.Node{favoriteBody(cx, entry())}}}}
			}}},
			Footer: []core.Node{core.View{Style: core.Style{Direction: core.Row, JustifyContent: core.JustifyEnd, Gap: 8, Wrap: core.Wrap}, Children: []core.Node{
				ui.Button{Text: apptext.T("复制收藏"), Icon: lucide.Copy, Variant: ui.ButtonTinted,
					TestID: "favorite-full-copy", OnPress: func() { a.copyFavorite(entry()) }},
				ui.Button{Text: apptext.T("打开原会话"), Icon: lucide.ArrowUpRight, Variant: ui.ButtonTinted, TestID: "favorite-full-open",
					Disabled: func() bool { return entry().SessionID == "" }, OnPress: func() { close(); a.openFavorite(entry()) }},
				ui.Button{Text: apptext.T("关闭"), Variant: ui.ButtonPrimary, TestID: "favorite-full-close", OnPress: close},
			}}},
		}
	})
}
