package viewkit

import (
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// WrappingButton lets a panel action grow with its label.
func WrappingButton(button ui.Button) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		height, font, inset, glyph := ui.ButtonHeight, PanelTextSize, core.Points(14), PanelDetailIconSize
		if button.Size == ui.SizeSmall {
			height, font, inset, glyph = PanelActionSize, PanelCaptionSize, 10, 12
		}
		busy := func() bool { return button.Busy != nil && button.Busy() }
		foreground := func() core.Color {
			if button.Color != nil {
				return ui.White(1)
			}
			if button.Variant == ui.ButtonPrimary {
				return colors.OnAccent()
			}
			return colors.Text()
		}
		contentStyle := func() core.Style {
			st := core.Style{Color: foreground()}
			if busy() {
				st.Opacity = core.Alpha(0)
			}
			return st
		}
		var children []core.Node
		if button.Icon != nil {
			children = append(children, core.View{StyleFunc: contentStyle, Children: []core.Node{ui.Icon(button.Icon, glyph, foreground)}})
		}
		children = append(children, core.Text{Content: button.Text, ContentFunc: button.TextFunc,
			Style: core.Style{FontSize: font, FlexShrink: 1, MinWidth: core.Pt(0)}.Merge(button.TextStyle), StyleFunc: contentStyle})
		if button.Busy != nil {
			children = append(children, core.Show{When: button.Busy, Then: func(*core.Scope) core.Node {
				return core.View{Style: core.Style{Position: core.Absolute, Top: core.Pt(0), Right: core.Pt(0), Bottom: core.Pt(0), Left: core.Pt(0),
					AlignItems: core.AlignCenter, JustifyContent: core.JustifyCenter}, Children: []core.Node{ui.Spinner{Size: glyph, Tint: foreground}}}
			}})
		}
		label, labelFunc := button.Label, button.LabelFunc
		if label == "" && labelFunc == nil {
			label, labelFunc = button.Text, button.TextFunc
		}
		return base.Button{Ref: button.Ref, LabelledBy: button.LabelledBy, AutoFocus: button.AutoFocus,
			Label: label, LabelFunc: labelFunc, TestID: button.TestID, Disabled: button.Disabled, Busy: button.Busy,
			OnPress: func(core.PressEvent) {
				if !busy() && button.OnPress != nil {
					button.OnPress()
				}
			},
			Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, JustifyContent: core.JustifyCenter, Gap: 6,
				MinWidth: core.Pt(0), MaxWidth: core.Pct(100), Padding: core.Symmetric(0, inset), CornerRadius: ui.RadiusControl,
				Disabled: &core.Style{Opacity: core.Alpha(0.4)}}.Merge(button.Style),
			StyleFunc: func() core.Style {
				background, hover, pressed := core.Color(0), colors.Hover(), colors.Pressed()
				switch {
				case button.Color != nil:
					background = button.Color()
					hover, pressed = ui.Mix(background, ui.Black(1), 0.12), ui.Mix(background, ui.Black(1), 0.25)
				case button.Variant == ui.ButtonPrimary:
					p := cx.Palette()
					background, hover, pressed = p.Accent, p.AccentHover, p.AccentPressed
				case button.Variant == ui.ButtonSecondary:
					text := colors.Text()
					background, hover, pressed = ui.Alpha(text, 0.08), ui.Alpha(text, 0.12), ui.Alpha(text, 0.18)
				}
				minimum := max(height, PanelLineHeight*core.Points(max(1, cx.Env().FontScale())))
				minWidth := core.Pt(0)
				if ui.Touch(cx) {
					minimum = max(minimum, TouchTargetSize)
					minWidth = core.Pt(TouchTargetSize)
				}
				return core.Style{MinHeight: core.Pt(minimum), MinWidth: minWidth,
					Background: background, Hover: &core.Style{Background: hover}, Active: &core.Style{Background: pressed}, FocusVisible: ui.FocusRing(cx, 2)}
			}, Children: children}
	})
}
