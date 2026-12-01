//go:build !js && !android && !ios

package workbench

import (
	"math"
	"strconv"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// Keep the typed draft separate from the saved value so rejected commits can
// explain the error without losing the input node or changing settings.json.
func (a *app) piNumberControl(spec piSettingSpec, style core.Style) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		format := func(value float64) string { return strconv.FormatFloat(value, 'f', -1, 64) }
		saved, _ := piFloat64(a.piSettingValue(spec.Path))
		draft := core.NewSignal(cx, format(saved))
		invalid := core.NewSignal(cx, "")
		focused := core.NewSignal(cx, false)
		cx.Effect(func() {
			value, _ := piFloat64(a.piSettingValue(spec.Path))
			if value != saved {
				untouched := draft.GetUntracked() == format(saved)
				saved = value
				if untouched {
					draft.Set(format(value))
					invalid.Set("")
				}
			}
		})
		commit := func() {
			value, err := piParseSetting(spec, draft.GetUntracked())
			if err != nil {
				invalid.Set(err.Error())
				return
			}
			number, _ := piFloat64(value)
			if math.IsNaN(number) || math.IsInf(number, 0) || number < 0 || math.Trunc(number) != number {
				invalid.Set("请输入非负整数")
				return
			}
			if err := piValidateSetting(spec, number); err != nil {
				invalid.Set(err.Error())
				return
			}
			invalid.Set("")
			a.setPiSetting(spec.Path, number)
			draft.Set(format(number))
		}
		nudge := func(delta float64) {
			value, _ := piFloat64(a.piSettingValue(spec.Path))
			if current, ok := strconv.ParseFloat(draft.GetUntracked(), 64); ok == nil && !math.IsNaN(current) && !math.IsInf(current, 0) {
				value = current
			}
			draft.Set(format(value + delta))
			commit()
		}
		field := core.Input{Value: draft.Get, OnChange: draft.Set, OnSubmit: func(string) { commit() }, OnBlur: func() { focused.Set(false); commit() }, OnFocus: func() { focused.Set(true) },
			Invalid: func() bool { return invalid.Get() != "" }, Label: apptext.T(spec.Label), TestID: piSettingID(spec.Path), Role: core.RoleSpinButton, NoAutoCorrect: true,
			AccessibilityValue:   func() core.AccessibilityValue { return core.AccessibilityValue{Text: draft.Get(), Now: float32(saved)} },
			AccessibilityActions: []core.AccessibilityAction{{Name: core.ActionIncrement}, {Name: core.ActionDecrement}},
			OnAccessibilityAction: func(action string) {
				if action == core.ActionIncrement {
					nudge(1)
				} else if action == core.ActionDecrement {
					nudge(-1)
				}
			},
			Style: ui.TypeBody.Merge(core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Padding: core.Symmetric(0, 10)}),
			StyleFunc: func() core.Style {
				return core.Style{Color: colors.Text(), CaretColor: colors.Accent(), SelectionColor: colors.Now().Selection, FocusVisible: ui.FocusRing(cx, -2)}
			},
		}
		stepper := func(up bool) core.Node {
			icon, delta := lucide.ChevronDown, -1.0
			if up {
				icon, delta = lucide.ChevronUp, 1
			}
			stepStyle := core.Style{Width: core.Pt(22), FlexGrow: 1, FlexBasis: core.Pt(0), AlignItems: core.AlignCenter, JustifyContent: core.JustifyCenter}
			if ui.Touch(cx) {
				stepStyle = stepStyle.Merge(core.Style{Width: core.Pt(ui.ButtonHeight), FlexGrow: 0, FlexBasis: core.Pt(ui.ButtonHeight)})
			}
			return core.View{NoFocus: true, ImportantForAccessibility: core.ImportantNoHideDescendants,
				Style: stepStyle,
				StyleFunc: func() core.Style {
					return core.Style{Borders: core.Edges{Left: 1}, BorderColor: colors.FieldBorder(), Hover: &core.Style{Background: colors.Hover()}, Active: &core.Style{Background: colors.Pressed()}}
				},
				OnPress: func(core.PressEvent) { nudge(delta) }, Children: []core.Node{ui.Icon(icon, 12, colors.Muted)}}
		}
		controlsStyle := core.Style{}
		if ui.Touch(cx) {
			controlsStyle.Direction = core.RowReverse
		}
		return core.View{Style: style.Merge(core.Style{Gap: 3}), Children: []core.Node{
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignStretch, Height: core.Pt(ui.ButtonHeight), CornerRadius: ui.RadiusControl, BorderWidth: 1, Overflow: core.Hidden},
				StyleFunc: func() core.Style {
					border := colors.FieldBorder()
					if invalid.Get() != "" {
						border = colors.Danger()
					} else if focused.Get() {
						border = colors.Accent()
					}
					return core.Style{BorderColor: border, Background: colors.Field()}
				},
				Children: []core.Node{field, core.View{Style: controlsStyle, Children: []core.Node{stepper(true), stepper(false)}}}},
			core.Show{When: focused.Get, Then: func(cx *core.Scope) core.Node {
				for _, key := range []struct {
					name  string
					delta float64
				}{{"up", 1}, {"down", -1}, {"pageup", 10}, {"pagedown", -10}} {
					cx.OnKeyWith(key.name, core.KeyOptions{When: core.KeyAlways, Repeat: true}, func() { nudge(key.delta) })
				}
				return nil
			}},
			core.Show{When: func() bool { return invalid.Get() != "" }, Then: func(*core.Scope) core.Node {
				return core.Text{ContentFunc: func() string { return apptext.T("未保存：%s。已保留原值。", apptext.T(invalid.Get())) }, TestID: piSettingID(spec.Path) + "-error",
					Style: core.Style{FontSize: viewkit.PanelMicroSize, LineHeight: 16, FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Danger)}
			}},
		}}
	})
}
