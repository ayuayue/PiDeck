//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// fileSortControl is the header's sort action. The choices live in a menu so
// the project name row keeps its icon actions on one line in a narrow drawer.
func (a *app) fileSortControl() core.Node {
	colors := ui.ColorsOf(a.cx)
	options := []struct {
		value fileSort
		label string
	}{
		{fileSortName, apptext.T("名称") + " A → Z"},
		{fileSortNameDesc, apptext.T("名称") + " Z → A"},
		{fileSortModified, apptext.T("修改时间") + " ↓"},
		{fileSortOldest, apptext.T("修改时间") + " ↑"},
		{fileSortType, apptext.T("格式") + " A → Z"},
		{fileSortTypeDesc, apptext.T("格式") + " Z → A"},
		{fileSortSize, apptext.T("大小") + " ↓"},
		{fileSortSmallest, apptext.T("大小") + " ↑"},
	}
	rows := []core.Node{core.Text{Content: apptext.T("排序"), MaxLines: 1,
		Style:     core.Style{FontSize: 10, LetterSpacing: 0.4, Padding: core.Edges{Top: 6, Left: 8, Bottom: 2}},
		StyleFunc: ui.Colored(colors.Faint)}}
	for _, option := range options {
		o := option
		rows = append(rows, base.MenuItem{
			Label:    o.label,
			TestID:   "files-sort-" + string(o.value),
			OnSelect: func() { a.files.setOrder(o.value) },
			Children: []core.Node{
				core.Text{Content: o.label, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
					Style:     core.Style{FontSize: 12.5, FlexGrow: 1, MinWidth: core.Pt(0)},
					StyleFunc: ui.Colored(colors.Text)},
				core.Show{When: func() bool { return a.files.order.Get() == o.value }, Then: func(*core.Scope) core.Node {
					return ui.Icon(lucide.Check, 12, colors.Accent)
				}},
			},
			Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8,
				MinHeight: core.Pt(30), Padding: core.Symmetric(0, 8), CornerRadius: 6},
			StyleFunc: func() core.Style {
				return core.Style{Hover: &core.Style{Background: colors.Hover()}, Active: &core.Style{Background: colors.Pressed()},
					FocusVisible: ui.FocusRing(a.cx, -2)}
			},
		})
	}
	menu := ui.Menu{
		Open:         a.files.sortOpen.Get,
		OnOpenChange: func(open bool, _ base.Reason) { a.files.sortOpen.Set(open) },
		Placement:    core.PlaceBottom, Align: core.AlignEnd,
		Trigger: ui.Button{Icon: lucide.ArrowDownUp, Label: apptext.T("排序"),
			Variant: ui.ButtonGhost, Size: ui.SizeSmall, Side: viewkit.PanelControlSize, IconSize: viewkit.PanelIconSize,
			Tint: colors.Muted},
		TestID: "files-sort", Children: rows,
	}
	return hintOf(func() string {
		current := a.files.order.Get()
		for _, o := range options {
			if current == o.value {
				return apptext.T("排序") + " · " + o.label
			}
		}
		return apptext.T("排序")
	}, menu)
}
