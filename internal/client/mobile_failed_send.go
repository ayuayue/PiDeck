package client

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// Failed requests keep their own text and attachments until explicitly recovered
// or dismissed; a later send must not replace an earlier failed snapshot.
type failedSendDraft struct {
	client  *remoteClient
	session string
	text    string
	images  []remotewire.Image
}

func (a *mobileApp) removeFailedSend(draft *failedSendDraft) {
	a.failedSends.Update(func(list []*failedSendDraft) []*failedSendDraft {
		out := make([]*failedSendDraft, 0, len(list))
		for _, item := range list {
			if item != draft {
				out = append(out, item)
			}
		}
		return out
	})
}

func (a *mobileApp) recoverFailedSend(draft *failedSendDraft) {
	if a.client != draft.client || a.active.GetUntracked() != draft.session {
		return
	}
	for _, item := range a.failedSends.GetUntracked() {
		if item != draft {
			continue
		}
		text := a.draft.GetUntracked()
		if text != "" && draft.text != "" {
			text += "\n\n"
		}
		a.draft.Set(text + draft.text)
		a.pending.Set(append(append([]remotewire.Image(nil), a.pending.GetUntracked()...), draft.images...))
		a.removeFailedSend(draft)
		return
	}
}

func (a *mobileApp) failedSendBar(cx *core.Scope) core.Node {
	colors := ui.ColorsOf(cx)
	return core.Dynamic(func(cx *core.Scope) core.Node {
		var draft *failedSendDraft
		for _, item := range a.failedSends.Get() {
			if item.client == a.client && item.session == a.active.Get() {
				draft = item
				break
			}
		}
		if draft == nil {
			return nil
		}
		preview := []string{draft.text}
		for _, image := range draft.images {
			preview = append(preview, image.Name)
		}
		return core.View{TestID: "mobile-failed-send", Style: core.Style{Gap: 4, Padding: core.All(viewkit.PanelGap)},
			Children: []core.Node{
				ui.Text(apptext.T("发送失败，内容可取回"), viewkit.PanelCaptionSize, ui.Medium, colors.Text),
				core.Scroll{Style: core.Style{MaxHeight: core.Pt(100), FlexShrink: 1}, Children: []core.Node{core.Text{
					Content: strings.Join(preview, "\n"), Selectable: core.SelectableOn,
					Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: viewkit.PanelLineHeight, Padding: core.Edges{Right: viewkit.PanelInset}}, StyleFunc: ui.Colored(colors.Muted)}}},
				ui.Text(apptext.T("取回内容会追加到当前草稿，已有输入和附件会保留。"), viewkit.PanelMicroSize, ui.Regular, colors.Muted),
				core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6}, Children: []core.Node{
					ui.Button{Text: apptext.T("复制"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "mobile-failed-send-copy", OnPress: func() { cx.SetClipboard(draft.text) }},
					ui.Button{Text: apptext.T("取回草稿"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "mobile-failed-send-recover", OnPress: func() { a.recoverFailedSend(draft) }},
					ui.Button{Text: apptext.T("关闭"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "mobile-failed-send-dismiss", OnPress: func() { a.removeFailedSend(draft) }},
				}},
			}}
	})
}
