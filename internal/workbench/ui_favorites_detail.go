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

func (a *app) favoriteManagementDetail(cx *core.Scope, e favoriteEntry) core.Node {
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
	switch {
	case e.Kind == favoriteSession:
		content = append(content, resourceEmpty(cx, apptext.T("会话"), apptext.T("会话引用：点开回到原对话。")))
	case strings.TrimSpace(e.Text) == "":
		content = append(content, resourceParagraph(cx, apptext.T("这条收藏没有正文")))
	default:
		content = append(content, viewkit.MarkdownSized(e.Text, nil, false, viewkit.PanelTextSize, viewkit.PanelLineHeight, core.Style{}))
	}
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
