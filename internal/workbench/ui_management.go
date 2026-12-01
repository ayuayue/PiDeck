//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// Management pages share the workspace's scale, independent of chat reading
// width. Search fields stay outside the changing lists to retain native focus.
func (a *app) managementHeader(cx *core.Scope, title, detail string, icon func() *core.SVG, action core.Node) core.Node {
	colors := ui.ColorsOf(cx)
	return core.View{StyleFunc: func() core.Style {
		return core.Style{Padding: core.All(viewkit.PanelInset), Gap: viewkit.PanelGap, FlexShrink: 0,
			MinWidth: core.Pt(0), Borders: core.Edges{Bottom: 1}, BorderColor: colors.Line()}
	}, Children: []core.Node{
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: viewkit.PanelGap, MinWidth: core.Pt(0)}, Children: []core.Node{
			core.View{StyleFunc: func() core.Style {
				return core.Style{Width: core.Pt(viewkit.PanelFieldHeight), Height: core.Pt(viewkit.PanelFieldHeight),
					AlignItems: core.AlignCenter, JustifyContent: core.JustifyCenter, CornerRadius: 9, Background: ui.Alpha(colors.Accent(), 0.1)}
			}, Children: []core.Node{ui.Icon(icon, viewkit.PanelTitleSize, colors.Accent)}},
			core.Text{ContentFunc: func() string { a.langRev.Get(); return apptext.T(title) },
				Style:     core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: viewkit.PanelTitleSize * 1.25, FontWeight: ui.Semibold},
				StyleFunc: ui.Colored(colors.Text)},
			action,
		}},
		core.Text{ContentFunc: func() string { a.langRev.Get(); return apptext.T(detail) }, MaxLines: 2,
			Style:     core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: viewkit.PanelLineHeight, MaxWidth: core.Pt(800), MinWidth: core.Pt(0)},
			StyleFunc: ui.Colored(colors.Muted)},
	}}
}

func (a *app) managementSearch(cx *core.Scope, id, placeholder string, value func() string, change func(string)) core.Node {
	colors := ui.ColorsOf(cx)
	return core.View{StyleFunc: func() core.Style {
		return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, MinWidth: core.Pt(0),
			Height: core.Pt(viewkit.PanelFieldHeight), Padding: core.Symmetric(0, 10), CornerRadius: 7,
			BorderWidth: 1, BorderColor: colors.FieldBorder(), Background: colors.Field()}
	}, Children: []core.Node{
		ui.Icon(lucide.Search, viewkit.PanelDetailIconSize, colors.Muted),
		core.Input{Value: value, OnChange: change, TestID: id,
			PlaceholderFunc: func() string { a.langRev.Get(); return apptext.T(placeholder) },
			LabelFunc:       func() string { a.langRev.Get(); return strings.TrimSuffix(apptext.T(placeholder), "…") },
			Style:           core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Height: core.Pt(viewkit.PanelControlSize), FontSize: viewkit.PanelTextSize},
			StyleFunc: func() core.Style {
				return core.Style{Color: colors.Text(), Background: colors.Field(), PlaceholderColor: colors.Muted(), CaretColor: colors.Accent(), SelectionColor: colors.Now().Selection}
			}},
		core.Show{When: func() bool { return value() != "" }, Then: func(*core.Scope) core.Node {
			return ui.IconButton{Icon: lucide.X, Label: apptext.T("清空搜索"), TestID: id + "-clear", Size: viewkit.PanelActionSize,
				IconSize: viewkit.PanelDetailIconSize, OnPress: func() { change("") }}
		}},
	}}
}

func (a *app) managementFilter(cx *core.Scope, id, label string, count func() int, selected func() bool, press func()) core.Node {
	colors := ui.ColorsOf(cx)
	return ui.Press{TestID: id, Role: core.RoleTab, LabelFunc: func() string { a.langRev.Get(); return apptext.T(label) },
		Selected: selected, OnPress: press, StyleFunc: func() core.Style {
			st := core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Height: core.Pt(viewkit.PanelControlSize),
				Padding: core.Symmetric(0, 10), CornerRadius: 6, BorderWidth: 1, BorderColor: core.Transparent,
				Hover: &core.Style{Background: colors.Hover()}, FocusVisible: ui.FocusRing(cx, -2)}
			if selected() {
				st.Background, st.BorderColor = ui.Alpha(colors.Accent(), 0.1), ui.Alpha(colors.Accent(), 0.3)
			}
			return st
		}, Children: []core.Node{core.Text{ContentFunc: func() string {
			a.langRev.Get()
			if count == nil {
				return apptext.T(label)
			}
			return fmt.Sprintf("%s  %d", apptext.T(label), count())
		}, Style: core.Style{FontSize: viewkit.PanelCaptionSize, FontWeight: ui.Medium}, StyleFunc: func() core.Style {
			if selected() {
				return core.Style{Color: colors.Accent()}
			}
			return core.Style{Color: colors.Muted()}
		}}}}
}

func managementPanel(cx *core.Scope, id string, style core.Style, children ...core.Node) core.Node {
	colors := ui.ColorsOf(cx)
	return core.View{TestID: id, StyleFunc: func() core.Style {
		return (core.Style{MinWidth: core.Pt(0), MinHeight: core.Pt(0), BorderWidth: 1, BorderColor: colors.Line(),
			CornerRadius: 10, Background: colors.Surface(), Overflow: core.Hidden}).Merge(style)
	}, Children: children}
}

func managementTag(cx *core.Scope, label string, ink func() core.Color) core.Node {
	return core.View{StyleFunc: func() core.Style {
		return core.Style{Padding: core.Symmetric(2, 7), CornerRadius: 5, Background: ui.Alpha(ink(), 0.1), FlexShrink: 0}
	}, Children: []core.Node{ui.Text(label, viewkit.PanelMicroSize, ui.Medium, ink)}}
}
