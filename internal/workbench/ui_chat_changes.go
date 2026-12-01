//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"path/filepath"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// changeSummary previews a few compact file cards. Large expanded summaries
// use a keyed window instead of rendering every file in a long turn at once.
func (a *app) changeSummary(s *session, t func() turn) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		s.uiSeq.Get()
		tt := t()
		changes := turnChanges(tt)
		if len(changes) == 0 {
			return nil
		}
		key := s.ID + "/changes/" + tt.ID
		open := s.toolOpen(key, false)
		added, removed := 0, 0
		for _, c := range changes {
			added += c.Added
			removed += c.Removed
		}
		header := ui.Press{Label: apptext.T("修改摘要"), TestID: "turn-changes", OnPress: func() { s.toggleOpen(key) },
			Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, MinHeight: core.Pt(24), Padding: core.Symmetric(0, 4)},
			Children: []core.Node{
				ui.Icon(lucide.FileDiff, 13, colors.Accent),
				ui.Text(fmt.Sprintf(apptext.T("修改 %d 个文件"), len(changes)), a.readingRowFont(), ui.Medium, colors.Muted),
				ui.Text(fmt.Sprintf("+%d", added), a.readingDetailFont(), ui.Medium, colors.Up),
				ui.Text(fmt.Sprintf("−%d", removed), a.readingDetailFont(), ui.Medium, colors.Danger),
				ui.IconOf(func() *core.SVG {
					if open {
						return lucide.ChevronDown()
					}
					return lucide.ChevronRight()
				}, 11.5, colors.Faint),
			}}
		shown := changes
		if !open && len(shown) > 3 {
			shown = shown[:3]
		}
		render := func(cx *core.Scope, change func() fileChange, index func() int) core.Node {
			return core.Dynamic(func(cx *core.Scope) core.Node { return a.changeCard(cx, s, change(), index()) })
		}
		var cards core.Node
		if open && len(shown) > 12 {
			cards = core.List{TestID: "turn-change-list", Count: func() int { return len(shown) },
				Key: func(i int) any { return shown[i].Path }, EstimatedSize: 36, Gap: 4,
				Style: core.Style{Height: core.Pt(200), Width: core.Pct(100), MaxWidth: core.Pt(296), MinWidth: core.Pt(0)},
				Row: func(cx *core.Scope, row core.ListRow) core.Node {
					return core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset}}, Children: []core.Node{
						core.Each(func() []fileChange {
							i := row.Index()
							if i >= len(shown) {
								return nil
							}
							return shown[i : i+1]
						}, func(c fileChange) string { return c.Path }, func(cx *core.Scope, c func() fileChange, _ func() int) core.Node {
							return render(cx, c, row.Index)
						}),
					}}
				}}
		} else {
			cards = core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6, MinWidth: core.Pt(0)},
				Children: []core.Node{core.Each(func() []fileChange { return shown }, func(c fileChange) string { return c.Path }, render)}}
		}
		rows := []core.Node{header, cards}
		if more := len(changes) - len(shown); more > 0 {
			rows = append(rows, ui.Button{Text: fmt.Sprintf(apptext.T("另有 %d 项"), more), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				TestID: "turn-changes-more", OnPress: func() { s.toggleOpen(key) }})
		}
		return core.View{TestID: "turn-change-summary", Style: core.Style{Gap: 5, MinWidth: core.Pt(0)}, Children: rows}
	})
}

func (a *app) changeCard(cx *core.Scope, s *session, change fileChange, index int) core.Node {
	colors := ui.ColorsOf(cx)
	caption := a.readingDetailFont()
	name := filepath.Base(filepath.FromSlash(change.Path))
	content := []core.Node{ui.Icon(lucide.FileDiff, 12, colors.Accent),
		core.Text{Content: name, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
			Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0), FontFamily: viewkit.MonoFont(), FontSize: caption}, StyleFunc: ui.Colored(colors.Text)}}
	if change.Added > 0 || change.Removed > 0 {
		content = append(content,
			ui.Tabular(ui.Text(fmt.Sprintf("+%d", change.Added), caption, ui.Medium, colors.Up)),
			ui.Tabular(ui.Text(fmt.Sprintf("−%d", change.Removed), caption, ui.Medium, colors.Danger)))
	}
	return core.View{TestID: "turn-change-card", Label: change.Path,
		StyleFunc: func() core.Style {
			return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, MaxWidth: core.Pt(280), FlexShrink: 1, MinWidth: core.Pt(0),
				CornerRadius: 6, BorderWidth: 1, BorderColor: colors.Border(), Background: colors.Surface(), Overflow: core.Hidden}
		}, Children: []core.Node{
			ui.Press{Label: apptext.T("查看差异") + " · " + change.Path, TestID: fmt.Sprintf("turn-change-%d", index),
				OnPress: func() { a.openChangedFile(s, change) }, Tooltip: hintCard(cx, func() string { return change.Path }),
				Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 5,
					MinHeight: core.Pt(30), Padding: core.Symmetric(4, 7)},
				StyleFunc: func() core.Style {
					return core.Style{Hover: &core.Style{Background: colors.Hover()}, FocusVisible: ui.FocusRing(cx, 2)}
				},
				Children: content},
			ui.IconButton{Icon: lucide.SquarePen, Label: apptext.T("编辑") + " · " + change.Path, TestID: fmt.Sprintf("turn-change-edit-%d", index),
				Size: 28, IconSize: 13, Tint: colors.Accent, OnPress: func() { a.editChangedFile(s, change.Path) }},
		}}
}
