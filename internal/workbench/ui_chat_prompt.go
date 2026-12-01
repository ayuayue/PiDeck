//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// turnPrompt is the user's side of a turn: identity above a right-aligned
// message bubble and the prompt's own actions below. It is built once and
// reads its text in a binding, so a later message does not redraw it.
func (a *app) turnPrompt(s *session, t func() turn) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		images := t().Images
		present := func() bool { tt := t(); return tt.Prompt != "" || len(images) > 0 }
		return core.Show{When: present, Then: func(cx *core.Scope) core.Node {
			var content []core.Node
			if len(images) > 0 {
				tiles := make([]core.Node, 0, len(images))
				for _, img := range images {
					tiles = append(tiles, a.transcriptImageTile(img))
				}
				content = append(content, core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6}, Children: tiles})
			}
			prompt := core.NewMemo(cx, func() string { return t().Prompt })
			content = append(content, core.Dynamic(func(cx *core.Scope) core.Node {
				text, files := viewkit.SplitPastedTextPrompt(prompt.Get())
				var nodes []core.Node
				if text != "" {
					nodes = append(nodes, core.Text{Content: text, TestID: "chat-prompt-text",
						Selectable: core.SelectableOn, Style: a.readingStyle(), StyleFunc: ui.Colored(colors.Text)})
				}
				for _, file := range files {
					nodes = append(nodes, core.View{TestID: "chat-prompt-file", Label: file.Name,
						Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, MinWidth: core.Pt(0),
							FlexShrink: 1, Padding: core.Symmetric(6, 8), CornerRadius: 8, BorderWidth: 1},
						StyleFunc: func() core.Style { return core.Style{Background: colors.Inset(), BorderColor: colors.Line()} },
						Children: []core.Node{
							ui.Icon(lucide.FileText, 12, colors.Muted),
							core.Text{Content: file.Name, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
								Style: core.Style{FontSize: a.readingDetailFont(), MinWidth: core.Pt(0), FlexShrink: 1}, StyleFunc: ui.Colored(colors.Muted)},
							core.Text{Content: viewkit.FileSize(int64(len(file.Text))),
								Style: core.Style{FontSize: a.readingDetailFont(), FlexShrink: 0}, StyleFunc: ui.Colored(colors.Faint)},
						}})
				}
				return core.View{Style: core.Style{MinWidth: core.Pt(0), Gap: 8}, Children: nodes}
			}))
			return core.View{Style: core.Style{AlignItems: core.AlignEnd, MinWidth: core.Pt(0), Gap: 8}, Children: []core.Node{
				a.turnPromptHeader(t),
				core.View{TestID: "chat-prompt-bubble", Style: core.Style{MinWidth: core.Pt(0), MaxWidth: core.Pct(85),
					Padding: core.Symmetric(12, 16), Gap: 8, CornerRadius: 16, BorderWidth: 1},
					StyleFunc: func() core.Style {
						surface := colors.Surface()
						if cx.Dark() {
							surface = ui.Mix(surface, colors.Text(), 0.08)
						}
						return core.Style{Background: surface, BorderColor: colors.Border()}
					}, Children: content},
				a.promptActions(s, t),
			}}
		}}
	})
}
