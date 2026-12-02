//go:build !js && !android && !ios

package workbench

// The pi settings page is schema-driven. Stable settings are split by user
// intent, while each control is chosen from the setting's value type.

import (
	"fmt"
	"math"
	"strconv"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) settingsPi() core.Node {
	reading := func() bool {
		a.piSetRev.Get()
		return a.piSetLoad != nil
	}
	return a.providerSettingsPage("settings-page", core.Dynamic(func(*core.Scope) core.Node { return a.piSettingsGroup() }),
		core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 8}, Children: []core.Node{
			ui.Button{Text: apptext.T("编辑 settings.json"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
				OnPress: func() { a.openPiConfigFile("settings.json") }},
			ui.Button{Text: apptext.T("重新读取"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "pi-settings-reload",
				Busy: reading, Disabled: reading, OnPress: a.loadPiSettings},
		}})
}

func (a *app) piSettingsGroup() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		groups := make([]string, 0, 10)
		rowsByGroup := map[string][]core.Node{}
		for _, spec := range piSettingSpecs() {
			if _, ok := rowsByGroup[spec.Group]; !ok {
				groups = append(groups, spec.Group)
			}
			rows := rowsByGroup[spec.Group]
			rows = append(rows, a.piSettingRow(spec))
			rowsByGroup[spec.Group] = rows
		}
		children := []core.Node{
			core.Text{Content: apptext.T("这里管理 pi 的 settings.json。没有写入的项会显示 pi 当前版本的默认值；第一次保存时会补齐有固定默认值的基础项。"), TestID: "pi-settings-scope",
				Style: core.Style{FontSize: 11, LineHeight: 18}, StyleFunc: ui.Colored(colors.Muted)},
		}
		children = append(children, core.Dynamic(func(*core.Scope) core.Node {
			a.piSetRev.Get()
			if a.piSetErr == "" {
				return nil
			}
			actions := []core.Node{core.Text{Content: a.piSetErr, Style: core.Style{FontSize: 10.5, LineHeight: 16, FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Danger)}}
			if a.piSet.saveResult != nil {
				actions = append(actions, ui.Button{Text: apptext.T("重试"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "pi-settings-retry",
					OnPress: func() { a.updatePiSettings(func(*piSettings) {}) }})
			}
			return core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 8, AlignItems: core.AlignCenter}, Children: actions}
		}))
		items := make([]ui.AccordionItem, len(groups))
		open := make([]*core.Signal[bool], len(groups))
		for i, group := range groups {
			open[i] = a.piSettingExpanded(a.cx, "group:"+group, i == 0)
			items[i] = ui.AccordionItem{Text: apptext.T(group), TestID: "pi-settings-group-" + strconv.Itoa(i),
				Content: core.View{Style: core.Style{Gap: 1}, Children: rowsByGroup[group]}}
		}
		if len(items) > 0 {
			children = append(children, ui.Accordion{Items: items, TestID: "pi-settings-groups",
				Open:         func(index int) bool { return open[index].Get() },
				OnOpenChange: func(index int, expanded bool) { open[index].Set(expanded) }})
		}
		children = append(children, core.Dynamic(func(*core.Scope) core.Node {
			a.piSetRev.Get()
			if a.piSet.Loaded || a.piSetLoad != nil || a.piSetErr != "" {
				return nil
			}
			return core.Text{Content: apptext.T("当前还没有 settings.json；修改任意设置后会自动创建，并保留其他未知字段。"),
				Style: core.Style{FontSize: 10.5, LineHeight: 16}, StyleFunc: ui.Colored(colors.Faint)}
		}))
		return core.View{Style: core.Style{Gap: 10}, Children: children}
	})
}

func (a *app) piSettingExpanded(cx *core.Scope, key string, initial bool) *core.Signal[bool] {
	if a.piSet.Expanded == nil {
		a.piSet.Expanded = map[string]*core.Signal[bool]{}
	}
	if expanded := a.piSet.Expanded[key]; expanded != nil {
		return expanded
	}
	expanded := core.NewSignal(cx, initial)
	a.piSet.Expanded[key] = expanded
	return expanded
}

func (a *app) piSettingRow(spec piSettingSpec) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		control := core.NewHolder(cx, func(cx *core.Scope) core.Node { return a.piSettingControl(cx, spec) })
		return core.Dynamic(func(cx *core.Scope) core.Node {
			_ = a.piSetRev.Get()
			colors := ui.ColorsOf(cx)
			description := apptext.T("修改后由之后启动的 pi 进程使用。") + "\n" + apptext.T("默认值：%s", apptext.T(piSettingDefaultText(spec)))
			if !a.piSet.Present[spec.Path] {
				description += "\n" + apptext.T("当前使用默认值")
			}
			label := core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 5, FlexShrink: 1, MinWidth: core.Pt(0)}, Children: []core.Node{
				ui.Tooltip{Text: description, Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0)}, Trigger: core.Text{Content: apptext.T(spec.Label), TestID: piSettingID(spec.Path) + "-label",
					Style: core.Style{FontSize: viewkit.PanelTextSize, LineHeight: viewkit.PanelLineHeight, FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)}},
			}}
			return core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 12, MinHeight: core.Pt(42), Padding: core.Symmetric(4, 2)}, Children: []core.Node{
				core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, FlexBasis: core.Pt(300), MinWidth: core.Pt(0), Gap: 3}, Children: []core.Node{
					label,
					core.Text{Content: apptext.T(spec.Help), TestID: piSettingID(spec.Path) + "-help", EllipsizeMode: core.EllipsizeClip,
						Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: 18, FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Muted)},
				}},
				core.View{Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0), MaxWidth: core.Pct(100)}, Children: []core.Node{control.Place()}},
			}}
		})
	})
}

func (a *app) piSettingControl(cx *core.Scope, spec piSettingSpec) core.Node {
	switch spec.Kind {
	case piSettingBool:
		return ui.Switch{Checked: func() bool {
			value, _ := a.piSettingValue(spec.Path).(bool)
			return value
		}, Label: apptext.T(spec.Label), TestID: piSettingID(spec.Path), OnChange: func(on bool) {
			a.setPiSetting(spec.Path, on)
		}}
	case piSettingLines:
		return a.piSettingLinesControl(spec)
	case piSettingJSON:
		return a.piSettingJSONControl(cx, spec)
	case piSettingNumber:
		if spec.Path == "compaction.reserveTokens" || spec.Path == "compaction.keepRecentTokens" {
			return a.piCompactionSettingControl(spec)
		}
		return a.piNumberControl(spec, core.Style{Width: core.Pt(246), MaxWidth: core.Pct(100)})
	case piSettingSelect:
		options := make([]ui.Option[string], 0, len(spec.Choices))
		for _, choice := range spec.Choices {
			choice := choice
			options = append(options, ui.Option[string]{Value: choice.Key, Label: apptext.T(choice.Label)})
		}
		return ui.Select[string]{Options: options, Value: func() string {
			value := a.piSettingValue(spec.Path)
			if choice, ok := piSettingChoiceFor(spec, value); ok {
				return choice.Key
			}
			if choice, ok := piSettingChoiceFor(spec, spec.Default); ok {
				return choice.Key
			}
			return ""
		}, OnChange: func(key string) {
			for _, choice := range spec.Choices {
				if choice.Key == key {
					a.setPiSetting(spec.Path, choice.Value)
					return
				}
			}
		}, Label: apptext.T(spec.Label), TestID: piSettingID(spec.Path), Style: settingsSelectStyle()}
	default:
		return a.piSettingEditor(cx, spec)
	}
}

const (
	piCompactionSliderMinPercent = 0.0
	piCompactionSliderMaxPercent = 50.0
	piCompactionReferenceWindow  = 200_000
)

// piCompactionSliderPercent maps a stored token count to the slider's bounded
// view. The number field remains the precise editor for values outside it.
func piCompactionSliderPercent(tokens float64, contextWindow int) float64 {
	if math.IsNaN(tokens) || math.IsInf(tokens, 0) || tokens < 0 || contextWindow <= 0 {
		return piCompactionSliderMinPercent
	}
	return math.Min(piCompactionSliderMaxPercent, tokens/float64(contextWindow)*100)
}

func piCompactionTokensFromPercent(percent float64, contextWindow int) float64 {
	if math.IsNaN(percent) || math.IsInf(percent, 0) || contextWindow <= 0 {
		return 0
	}
	return math.Max(0, math.Round(percent*float64(contextWindow)/100))
}

func piCompactionPercentText(percent float64) string {
	return strconv.FormatFloat(math.Round(percent*10)/10, 'f', -1, 64)
}

func piCompactionTokenText(tokens float64) string {
	return fmt.Sprintf("%.0f", math.Round(tokens))
}

func (a *app) piCompactionReferenceWindow() (int, string, bool) {
	providerID, _ := a.piSettingValue("defaultProvider").(string)
	modelID, _ := a.piSettingValue("defaultModel").(string)
	providerID, modelID = strings.TrimSpace(providerID), strings.TrimSpace(modelID)
	if providerID != "" && modelID != "" && a.providers != nil {
		for _, provider := range a.providers.Get() {
			if provider.ID != providerID {
				continue
			}
			for _, model := range provider.Models {
				if model.ID == modelID && model.ContextWindow > 0 {
					return model.ContextWindow, providerID + "/" + modelID, true
				}
			}
		}
	}
	return piCompactionReferenceWindow, "", false
}

func (a *app) piCompactionSettingControl(spec piSettingSpec) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		contextWindow := func() int {
			window, _, _ := a.piCompactionReferenceWindow()
			return window
		}
		currentTokens := func() float64 {
			value, _ := piFloat64(a.piSettingValue(spec.Path))
			return value
		}
		currentPercent := func() float64 { return piCompactionSliderPercent(currentTokens(), contextWindow()) }
		draftPath := "compaction.percent." + spec.Path
		draft := a.piDraft(cx, draftPath, piCompactionPercentText(currentPercent()))
		// Keep the preview aligned if the token field or the default model changes.
		cx.Effect(func() {
			a.piSetRev.Get()
			windowNow, _, _ := a.piCompactionReferenceWindow()
			value, _ := piFloat64(a.piSettingValue(spec.Path))
			next := piCompactionPercentText(piCompactionSliderPercent(value, windowNow))
			cx.Untrack(func() { draft.Set(next) })
		})
		draftPercent := func() float64 {
			value, err := strconv.ParseFloat(draft.Get(), 64)
			if err != nil || math.IsNaN(value) || math.IsInf(value, 0) {
				return currentPercent()
			}
			return math.Max(piCompactionSliderMinPercent, math.Min(piCompactionSliderMaxPercent, value))
		}
		colors := ui.ColorsOf(cx)
		id := piSettingID(spec.Path)
		return core.View{Style: core.Style{Width: core.Pt(246), MaxWidth: core.Pct(100), Gap: 5}, Children: []core.Node{
			ui.Slider{Value: draftPercent, OnChange: func(percent float64) {
				draft.Set(piCompactionPercentText(percent))
			}, Min: piCompactionSliderMinPercent, Max: piCompactionSliderMaxPercent, Step: 1,
				Label: apptext.T(spec.Label), TestID: id + "-percent", ValueText: func(percent float64) string {
					return apptext.T("≈%s Token · %s%%", piCompactionTokenText(piCompactionTokensFromPercent(percent, contextWindow())), piCompactionPercentText(percent))
				}, Style: core.Style{Width: core.Pct(100)}},
			core.Text{ContentFunc: func() string {
				percent := draftPercent()
				window := contextWindow()
				tokens := currentTokens()
				if math.Abs(percent-currentPercent()) > 0.01 {
					tokens = piCompactionTokensFromPercent(percent, window)
				} else if window > 0 {
					percent = tokens / float64(window) * 100
				}
				return apptext.T("≈%s Token · %s%%", piCompactionTokenText(tokens), piCompactionPercentText(percent))
			}, Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: 17}, StyleFunc: ui.Colored(colors.Muted)},
			core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
				a.piNumberControl(spec, core.Style{Width: core.Pt(160), MaxWidth: core.Pct(100)}),
				ui.Button{Text: apptext.T("保存"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: id + "-percent-save",
					Disabled: func() bool { return math.Abs(draftPercent()-currentPercent()) <= 0.01 },
					OnPress:  func() { a.setPiSetting(spec.Path, piCompactionTokensFromPercent(draftPercent(), contextWindow())) }},
			}},
			core.Show{When: func() bool { return spec.Path == "compaction.reserveTokens" }, Then: func(*core.Scope) core.Node {
				return core.Text{Content: apptext.T("预留 Token 是剩余上下文达到阈值时的压缩触发点，不是摘要长度。"),
					Style: core.Style{FontSize: viewkit.PanelMicroSize, LineHeight: 16}, StyleFunc: ui.Colored(colors.Faint)}
			}},
			core.Show{When: func() bool { return spec.Path == "compaction.keepRecentTokens" }, Then: func(*core.Scope) core.Node {
				return core.Text{Content: apptext.T("保留最近 Token 指压缩时不被总结的近期历史，不是摘要长度。"),
					Style: core.Style{FontSize: viewkit.PanelMicroSize, LineHeight: 16}, StyleFunc: ui.Colored(colors.Faint)}
			}},
			core.Text{Content: apptext.T("这里编辑全局值；按模型覆盖项可能另行生效。"),
				Style: core.Style{FontSize: viewkit.PanelMicroSize, LineHeight: 16}, StyleFunc: ui.Colored(colors.Faint)},
			core.Text{TestID: id + "-reference-model", ContentFunc: func() string {
				window, model, known := a.piCompactionReferenceWindow()
				if known {
					return apptext.T("滑块按默认模型 %s 的上下文窗口（%s Token）换算；设置仍保存为绝对 Token 数。", model, piCompactionTokenText(float64(window)))
				}
				return apptext.T("默认模型上下文窗口未知，滑块按 %s Token 参考窗口换算；设置仍保存为绝对 Token 数。", piCompactionTokenText(float64(piCompactionReferenceWindow)))
			}, Style: core.Style{FontSize: viewkit.PanelMicroSize, LineHeight: 16}, StyleFunc: ui.Colored(colors.Faint)},
		}}
	})
}

func (a *app) piDraft(cx *core.Scope, path, initial string) *core.Signal[string] {
	if a.piSet.Drafts == nil {
		a.piSet.Drafts = map[string]*core.Signal[string]{}
	}
	if draft := a.piSet.Drafts[path]; draft != nil {
		return draft
	}
	draft := core.NewSignal(cx, initial)
	a.piSet.Drafts[path] = draft
	return draft
}

func (a *app) piSettingEditor(cx *core.Scope, spec piSettingSpec) core.Node {
	colors := ui.ColorsOf(cx)
	saved := piSettingValueText(spec, a.piSettingValue(spec.Path))
	draft := a.piDraft(cx, spec.Path, saved)
	invalid := core.NewSignal(cx, "")
	cx.Effect(func() {
		value := piSettingValueText(spec, a.piSettingValue(spec.Path))
		if value != saved {
			untouched := draft.GetUntracked() == saved
			saved = value
			if untouched {
				draft.Set(value)
				invalid.Set("")
			}
		}
	})
	commit := func() {
		raw := draft.GetUntracked()
		if strings.TrimSpace(raw) == "" && !spec.Materialize &&
			(spec.Default == nil || (spec.Kind == piSettingText && fmt.Sprint(spec.Default) == "")) {
			invalid.Set("")
			a.resetPiSetting(spec.Path)
			draft.Set("")
			return
		}
		value, err := piParseSetting(spec, raw)
		if err == nil {
			err = piValidateSetting(spec, value)
		}
		if err != nil {
			invalid.Set(err.Error())
			return
		}
		invalid.Set("")
		a.setPiSetting(spec.Path, value)
		draft.Set(piSettingValueText(spec, value))
	}
	multiline := spec.Kind == piSettingJSON || spec.Kind == piSettingLines
	style := core.Style{Width: core.Pt(246), MaxWidth: core.Pct(100), MinHeight: core.Pt(30), Padding: core.Symmetric(6, 8), FontSize: viewkit.PanelCaptionSize,
		FontFamily: viewkit.MonoFont(), Color: colors.Text(), Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(), CornerRadius: 6}
	if multiline {
		style.Height = core.Pt(78)
		style.TextAlignVertical = core.TextAlignVerticalTop
	}
	return core.View{Style: core.Style{Width: core.Pt(246), MaxWidth: core.Pct(100), Gap: 3}, Children: []core.Node{
		core.Input{Value: draft.Get, OnChange: func(value string) { draft.Set(value); invalid.Set("") },
			OnSubmit: func(string) { commit() }, OnBlur: commit, Multiline: multiline, Label: apptext.T(spec.Label), TestID: piSettingID(spec.Path),
			Placeholder: apptext.T(piSettingDefaultText(spec)), Style: style},
		core.Show{When: func() bool { return invalid.Get() != "" }, Then: func(*core.Scope) core.Node {
			return core.Text{ContentFunc: func() string { return apptext.T(invalid.Get()) }, TestID: piSettingID(spec.Path) + "-error",
				Style: core.Style{FontSize: 10, LineHeight: 15}, StyleFunc: ui.Colored(colors.Danger)}
		}},
	}}
}

func piSettingID(path string) string {
	switch path {
	case "hideThinkingBlock":
		return "pi-hide-thinking"
	case "quietStartup":
		return "pi-quiet-startup"
	case "collapseChangelog":
		return "pi-collapse-changelog"
	case "defaultThinkingLevel":
		return "pi-default-thinking"
	case "retry.enabled":
		return "pi-retry-enabled"
	case "retry.maxRetries":
		return "pi-retry-max"
	case "compaction.enabled":
		return "pi-compaction-enabled"
	case "compaction.reserveTokens":
		return "pi-reserve-tokens"
	case "compaction.keepRecentTokens":
		return "pi-keep-tokens"
	default:
		return "pi-setting-" + strings.NewReplacer(".", "-", "_", "-").Replace(path)
	}
}

func piSettingDisplayValue(spec piSettingSpec, value any) string {
	if choice, ok := piSettingChoiceFor(spec, value); ok {
		return apptext.T(choice.Label)
	}
	return fmt.Sprint(value)
}
