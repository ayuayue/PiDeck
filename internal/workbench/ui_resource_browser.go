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

// The installed lists and markets share one reading rhythm. Only an expanded
// item shows long prose; its actions remain separate keyboard targets.
func resourceRow(cx *core.Scope, id, title, summary, meta string, icon func() *core.SVG, selected bool, selectItem func(), actions, detail []core.Node) core.Node {
	colors := ui.ColorsOf(cx)
	texts := []core.Node{core.Text{Content: title, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
		Style: core.Style{FontSize: viewkit.PanelTextSize, LineHeight: viewkit.PanelLineHeight, FontWeight: ui.Medium}, StyleFunc: ui.Colored(colors.Text)}}
	if summary != "" {
		texts = append(texts, core.Text{Content: strings.Join(strings.Fields(summary), " "), MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
			Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: 18, FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Muted)})
	}
	if meta != "" {
		texts = append(texts, core.Text{Content: meta, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
			Style: core.Style{FontSize: viewkit.PanelMicroSize, LineHeight: 17}, StyleFunc: ui.Colored(colors.Faint)})
	}
	main := core.View{TestID: id + "-select", Role: core.RoleButton, Label: title,
		OnPress: func(core.PressEvent) { selectItem() },
		StyleFunc: func() core.Style {
			return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 10,
				FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Padding: core.Symmetric(10, 8), CornerRadius: 6,
				FocusVisible: ui.FocusRing(cx, -2)}
		}, Children: []core.Node{
			ui.Icon(icon, viewkit.PanelIconSize, colors.Muted),
			core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 2}, Children: texts},
			ui.IconOf(func() *core.SVG {
				if selected {
					return lucide.ChevronDown()
				}
				return lucide.ChevronRight()
			}, 12, colors.Faint),
		}}
	children := []core.Node{core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 4}, Children: []core.Node{
		main, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 4, FlexShrink: 0}, Children: actions},
	}}}
	if selected && len(detail) > 0 {
		children = append(children, core.View{TestID: id + "-detail", Style: core.Style{Padding: core.Edges{Top: 2, Left: 34, Right: 8, Bottom: 14}, Gap: 10}, Children: detail})
	}
	return core.View{TestID: id, StyleFunc: func() core.Style {
		st := core.Style{MinWidth: core.Pt(0), FlexShrink: 0, Borders: core.Edges{Bottom: 1}, BorderColors: core.EdgeColors{Bottom: colors.Now().Line}}
		if selected {
			st.Background = colors.Inset()
		}
		return st
	}, Children: children}
}

func resourceParagraph(cx *core.Scope, text string) core.Node {
	return core.Text{Content: text, Selectable: core.SelectableOn,
		Style:     core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: viewkit.PanelLineHeight, FlexShrink: 1, MinWidth: core.Pt(0), MaxWidth: core.Pt(680)},
		StyleFunc: ui.Colored(ui.ColorsOf(cx).Muted)}
}

func resourceBadge(cx *core.Scope, label string) core.Node {
	colors := ui.ColorsOf(cx)
	return core.View{StyleFunc: func() core.Style {
		return core.Style{Padding: core.Symmetric(2, 7), CornerRadius: 5, Background: colors.Inset(), FlexShrink: 0}
	},
		Children: []core.Node{ui.Text(label, viewkit.PanelMicroSize, ui.Medium, colors.Muted)}}
}

func resourceSearch(cx *core.Scope, id, placeholder string, value func() string, change func(string), submit func(string)) core.Node {
	colors := ui.ColorsOf(cx)
	return core.View{StyleFunc: func() core.Style {
		return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 7, Height: core.Pt(viewkit.PanelFieldHeight),
			FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(100), Padding: core.Symmetric(0, 10),
			Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(), CornerRadius: 7}
	}, Children: []core.Node{
		ui.Icon(lucide.Search, viewkit.PanelDetailIconSize, colors.Faint),
		core.Input{Value: value, OnChange: change, OnSubmit: submit, TestID: id, Label: placeholder, Placeholder: placeholder,
			Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Height: core.Pt(viewkit.PanelControlSize), FontSize: viewkit.PanelTextSize},
			StyleFunc: func() core.Style {
				return core.Style{Color: colors.Text(), PlaceholderColor: colors.Faint(), CaretColor: colors.Text(), SelectionColor: colors.Now().Selection}
			}},
		core.Show{When: func() bool { return value() != "" }, Then: func(*core.Scope) core.Node {
			return ui.IconButton{Icon: lucide.X, Label: apptext.T("清空搜索"), TestID: id + "-clear", Size: 22, IconSize: 12, OnPress: func() { change("") }}
		}},
	}}
}

func resourceEmpty(cx *core.Scope, title, detail string) core.Node {
	colors := ui.ColorsOf(cx)
	return core.View{Style: core.Style{Padding: core.Symmetric(32, 16), Gap: 8, AlignItems: core.AlignCenter}, Children: []core.Node{
		ui.Icon(lucide.Search, 24, colors.Faint),
		ui.Text(title, viewkit.PanelTextSize, ui.Medium, colors.Text),
		resourceParagraph(cx, detail),
	}}
}

func resourceCount(cx *core.Scope, shown, total int) core.Node {
	return ui.Text(apptext.T("显示 %d / %d 项", shown, total), viewkit.PanelMicroSize, ui.Regular, ui.ColorsOf(cx).Faint)
}

func resourceMatches(query string, values ...string) bool {
	query = strings.ToLower(strings.TrimSpace(query))
	if query == "" {
		return true
	}
	return strings.Contains(strings.ToLower(strings.Join(values, "\n")), query)
}

func catalogStatus(cx *core.Scope, busy bool, message string, retry func()) core.Node {
	colors := ui.ColorsOf(cx)
	if busy {
		return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Padding: core.Symmetric(8, 0)}, Children: []core.Node{
			ui.Spinner{Size: 14}, ui.Text(apptext.T("正在加载市场内容…"), viewkit.PanelCaptionSize, ui.Regular, colors.Muted),
		}}
	}
	if message == "" {
		return nil
	}
	return core.View{TestID: "catalog-error", Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
		core.Text{Content: message, MaxLines: 3, Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: viewkit.PanelCaptionSize, LineHeight: 18}, StyleFunc: ui.Colored(colors.Danger)},
		ui.Button{Text: apptext.T("重试"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: retry},
	}}
}

func catalogMetric(n int64) string {
	switch {
	case n >= 1000000:
		return fmt.Sprintf("%.1fM", float64(n)/1000000)
	case n >= 1000:
		return fmt.Sprintf("%.1fk", float64(n)/1000)
	default:
		return fmt.Sprint(n)
	}
}
