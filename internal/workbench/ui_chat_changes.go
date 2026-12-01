//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"path/filepath"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

const changeChipHeight core.Points = 24

// changeSummary previews file labels and windows long expanded lists.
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
		const preview = 3
		shown := changes
		var toggle core.Node
		if more := len(changes) - preview; more > 0 {
			label, caption := apptext.T("另有 %d 项", more), fmt.Sprintf("+%d", more)
			if open {
				label, caption = apptext.T("收起"), apptext.T("收起")
			} else {
				shown = shown[:preview]
			}
			toggle = base.Button{Label: label, TestID: "turn-changes-more", Expanded: func() bool { return open },
				OnPress: func(core.PressEvent) { s.toggleOpen(key) },
				Style: core.Style{MinHeight: core.Pt(changeChipHeight), AlignItems: core.AlignCenter,
					JustifyContent: core.JustifyCenter, Padding: core.Symmetric(0, 6), CornerRadius: ui.RadiusControl},
				StyleFunc: func() core.Style {
					return core.Style{Hover: &core.Style{Background: colors.Hover()}, FocusVisible: ui.FocusRing(cx, 2)}
				},
				Children: []core.Node{ui.Text(caption, a.readingDetailFont()-1, ui.Medium, colors.Muted)},
			}
		}
		render := func(cx *core.Scope, change func() fileChange, index func() int) core.Node {
			return core.Dynamic(func(cx *core.Scope) core.Node { return a.changeCard(cx, s, change(), index()) })
		}
		if len(shown) > 12 {
			cards := core.List{TestID: "turn-change-list", Count: func() int { return len(shown) },
				Key: func(i int) any { return shown[i].Path }, EstimatedSize: changeChipHeight + 2, Gap: 4,
				Style: core.Style{Height: core.Pt(200), Width: core.Pct(100), MaxWidth: core.Pt(256), MinWidth: core.Pt(0)},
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
			return core.View{TestID: "turn-change-summary", Style: core.Style{AlignItems: core.AlignStart, Gap: 4, MinWidth: core.Pt(0)},
				Children: []core.Node{cards, toggle}}
		}
		cards := core.Each(func() []fileChange { return shown }, func(c fileChange) string { return c.Path }, render)
		return core.View{TestID: "turn-change-summary",
			Style:    core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 4, MinWidth: core.Pt(0)},
			Children: []core.Node{cards, toggle}}
	})
}

func (a *app) changeCard(cx *core.Scope, s *session, change fileChange, index int) core.Node {
	colors := ui.ColorsOf(cx)
	name := filepath.Base(filepath.FromSlash(change.Path))
	hint := change.Path
	if change.Added > 0 || change.Removed > 0 {
		hint += fmt.Sprintf("\n+%d −%d", change.Added, change.Removed)
	}
	return core.View{TestID: "turn-change-card", Label: change.Path,
		StyleFunc: func() core.Style {
			return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, MaxWidth: core.Pt(240), FlexShrink: 1, MinWidth: core.Pt(0),
				CornerRadius: ui.RadiusControl, BorderWidth: 1, BorderColor: colors.Border(), Background: colors.Surface(), Overflow: core.Hidden}
		}, Children: []core.Node{
			ui.Press{Label: apptext.T("查看差异") + " · " + change.Path, TestID: fmt.Sprintf("turn-change-%d", index),
				OnPress: func() { a.openChangedFile(s, change) }, Tooltip: hintCard(cx, func() string { return hint }),
				Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0),
					MinHeight: core.Pt(changeChipHeight), Padding: core.Symmetric(1, 6)},
				StyleFunc: func() core.Style {
					return core.Style{Hover: &core.Style{Background: colors.Hover()}, FocusVisible: ui.FocusRing(cx, 2)}
				},
				Children: []core.Node{core.Text{Content: name, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
					Style:     core.Style{FlexShrink: 1, MinWidth: core.Pt(0), FontFamily: viewkit.MonoFont(), FontSize: a.readingDetailFont() - 1},
					StyleFunc: ui.Colored(colors.Text)}}},
			ui.IconButton{Icon: lucide.SquarePen, Label: apptext.T("编辑") + " · " + change.Path, TestID: fmt.Sprintf("turn-change-edit-%d", index),
				Size: changeChipHeight, IconSize: 11, Tint: colors.Accent, OnPress: func() { a.editChangedFile(s, change.Path) }},
		}}
}
