//go:build !js && !android && !ios

package workbench

// Complex settings values are edited as structures: string lists become tags
// and maps become rows of named fields, so users never type JSON by hand. The
// file format stays whatever pi documents; only the editor is simplified.

import (
	"sort"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// piSettingLinesControl edits a list of strings as removable tags.
func (a *app) piSettingLinesControl(spec piSettingSpec) core.Node {
	if spec.Path == "defaultTools" {
		return a.piDefaultToolsControl(spec)
	}
	return core.Dynamic(func(cx *core.Scope) core.Node {
		return ui.TagInput{
			Tags:        func() []string { return piStringSlice(a.piSettingValue(spec.Path)) },
			OnChange:    func(tags []string) { a.setPiSetting(spec.Path, tags) },
			Placeholder: apptext.T("输入"),
			Label:       apptext.T(spec.Label),
			TestID:      piSettingID(spec.Path),
			RemoveLabel: func(tag string) string { return apptext.T("移除 %s", tag) },
			Style:       core.Style{Width: core.Pt(246), MaxWidth: core.Pct(100)},
		}
	})
}

// piDefaultToolNames is the built-in tool set pi documents. The separate tag
// field below keeps extension names and +name/-name rules editable too.
var piDefaultToolNames = []string{
	"read", "bash", "edit", "write", "powershell", "grep", "find", "ls", "codemode", "tool_search",
}

func piDefaultToolName(value string) bool {
	for _, name := range piDefaultToolNames {
		if value == name {
			return true
		}
	}
	return false
}

func piDefaultToolOptions() []ui.Option[string] {
	options := make([]ui.Option[string], 0, len(piDefaultToolNames))
	for _, name := range piDefaultToolNames {
		options = append(options, ui.Option[string]{Value: name, Label: name})
	}
	return options
}

func piDefaultToolCustomValues(value any) []string {
	values := piStringSlice(value)
	custom := make([]string, 0, len(values))
	for _, value := range values {
		if !piDefaultToolName(value) {
			custom = append(custom, value)
		}
	}
	return custom
}

func piDefaultToolKnownValues(value any) []string {
	values := piStringSlice(value)
	known := make([]string, 0, len(values))
	for _, value := range values {
		if piDefaultToolName(value) {
			known = append(known, value)
		}
	}
	return known
}

// piMergeDefaultToolValues changes one side of the editor without reordering
// the other side. This matters because +name/-name entries are applied in
// order by pi.
func piMergeDefaultToolValues(current, known, custom []string) []string {
	knownSet := make(map[string]bool, len(known))
	for _, value := range known {
		knownSet[value] = true
	}
	customSet := make(map[string]bool, len(custom))
	for _, value := range custom {
		customSet[value] = true
	}
	out := make([]string, 0, len(known)+len(custom))
	for _, value := range current {
		switch {
		case piDefaultToolName(value):
			if knownSet[value] {
				out = append(out, value)
				delete(knownSet, value)
			}
		case customSet[value]:
			out = append(out, value)
			delete(customSet, value)
		}
	}
	for _, value := range known {
		if knownSet[value] {
			out = append(out, value)
			delete(knownSet, value)
		}
	}
	for _, value := range custom {
		if customSet[value] {
			out = append(out, value)
			delete(customSet, value)
		}
	}
	return out
}

func (a *app) piDefaultToolsControl(spec piSettingSpec) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		_ = a.piSetRev.Get()
		current := piStringSlice(a.piSettingValue(spec.Path))
		return core.View{Style: core.Style{Width: core.Pt(246), MaxWidth: core.Pct(100), Gap: 5}, Children: []core.Node{
			ui.Combobox[string]{
				Options:  piDefaultToolOptions(),
				Multiple: true,
				Value:    func() []string { return piDefaultToolKnownValues(a.piSettingValue(spec.Path)) },
				OnChange: func(known []string) {
					a.setPiSetting(spec.Path, piMergeDefaultToolValues(current, known, piDefaultToolCustomValues(a.piSettingValue(spec.Path))))
				},
				Placeholder: apptext.T("搜索"),
				Empty:       apptext.T("没有匹配的内容"),
				Label:       apptext.T(spec.Label),
				TestID:      piSettingID(spec.Path),
				Style:       settingsSelectStyle(),
			},
			ui.TagInput{
				Tags: func() []string { return piDefaultToolCustomValues(a.piSettingValue(spec.Path)) },
				OnChange: func(custom []string) {
					a.setPiSetting(spec.Path, piMergeDefaultToolValues(current, piDefaultToolKnownValues(a.piSettingValue(spec.Path)), custom))
				},
				Accept:      func(value string) bool { return !piDefaultToolName(strings.TrimSpace(value)) },
				Placeholder: apptext.T("自定义"),
				Label:       apptext.T("自定义"),
				TestID:      piSettingID(spec.Path) + "-custom",
				RemoveLabel: func(tag string) string { return apptext.T("移除 %s", tag) },
				Style:       core.Style{Width: core.Pct(100), MaxWidth: core.Pct(100)},
			},
		}}
	})
}

// piSettingJSONControl picks the structure the setting documents; anything
// unknown keeps the raw editor.
func (a *app) piSettingJSONControl(cx *core.Scope, spec piSettingSpec) core.Node {
	switch spec.Path {
	case "modelThinkingLevels":
		return a.piThinkingLevelsControl(spec)
	case "thinkingBudgets":
		return a.piThinkingBudgetsControl(spec)
	case "compaction.modelOverrides":
		return a.piCompactionOverridesControl(spec)
	case "skills", "packages":
		return a.piStringListControl(spec)
	}
	return a.piSettingEditor(cx, spec)
}

func (a *app) piStringListControl(spec piSettingSpec) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		values, ok := a.piSettingValue(spec.Path).([]any)
		if !ok {
			return a.piSettingEditor(cx, spec)
		}
		list := make([]string, 0, len(values))
		for _, value := range values {
			text, isText := value.(string)
			if !isText {
				return a.piSettingEditor(cx, spec)
			}
			list = append(list, text)
		}
		return ui.TagInput{
			Tags: func() []string { return list }, OnChange: func(tags []string) {
				next := make([]any, 0, len(tags))
				for _, tag := range tags {
					next = append(next, tag)
				}
				a.setPiSetting(spec.Path, next)
			}, Placeholder: apptext.T("输入"), Label: apptext.T(spec.Label), TestID: piSettingID(spec.Path),
			RemoveLabel: func(tag string) string { return apptext.T("移除 %s", tag) },
			Style:       core.Style{Width: core.Pt(246), MaxWidth: core.Pct(100)},
		}
	})
}

// piThinkingLevelsControl edits provider/modelId → thinking level.
func (a *app) piThinkingLevelsControl(spec piSettingSpec) core.Node {
	return a.piMapRows(spec, "供应商/模型", "等级", func(cx *core.Scope, key string, value any) core.Node {
		return ui.Select[string]{Options: piThinkingOptions(), Value: func() string {
			level, _ := value.(string)
			return level
		}, OnChange: func(level string) { a.setPiMapEntry(spec.Path, key, level) },
			Label: apptext.T("等级"), TestID: piSettingID(spec.Path) + "-level-" + piStoreKey(key), Style: core.Style{Width: core.Pt(120)}}
	})
}

// piThinkingBudgetsControl edits minimal/low/medium/high → token budget.
func (a *app) piThinkingBudgetsControl(spec piSettingSpec) core.Node {
	return a.piMapRows(spec, "等级", "Token", func(cx *core.Scope, key string, value any) core.Node {
		return ui.NumberInput{Value: func() float64 {
			number, _ := piFloat64(value)
			return number
		}, OnChange: func(number float64) { a.setPiMapEntry(spec.Path, key, number) },
			Min: 0, Step: 1, NoSnap: true, Label: apptext.T("Token"), TestID: piSettingID(spec.Path) + "-tokens-" + piStoreKey(key),
			Style: core.Style{Width: core.Pt(120)}}
	})
}

// piCompactionOverridesControl edits provider/modelId → reserve and recent
// token overrides.
func (a *app) piCompactionOverridesControl(spec piSettingSpec) core.Node {
	return a.piMapRows(spec, "供应商/模型", "预留 Token / 保留 Token", func(cx *core.Scope, key string, value any) core.Node {
		entry, _ := value.(map[string]any)
		field := func(name, label, id string) core.Node {
			return ui.NumberInput{Value: func() float64 {
				number, _ := piFloat64(entry[name])
				return number
			}, OnChange: func(number float64) {
				next := make(map[string]any, len(entry))
				for k, v := range entry {
					next[k] = v
				}
				next[name] = number
				a.setPiMapEntry(spec.Path, key, next)
			}, Min: 0, Step: 1, NoSnap: true, Label: apptext.T(label), TestID: piSettingID(spec.Path) + "-" + id + "-" + piStoreKey(key),
				Style: core.Style{Width: core.Pt(110)}}
		}
		return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
			field("reserveTokens", "预留 Token", "reserve"), field("keepRecentTokens", "保留 Token", "keep"),
		}}
	})
}

// piMapRows lays out a map setting as one row per key, with a form that adds
// a new key. Rows read the stored map on every pass, so removing one is enough
// to rebuild.
func (a *app) piMapRows(spec piSettingSpec, keyLabel, hint string, row func(cx *core.Scope, key string, value any) core.Node) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		values, _ := a.piSettingValue(spec.Path).(map[string]any)
		keys := make([]string, 0, len(values))
		for key := range values {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		rows := make([]core.Node, 0, len(keys)+2)
		for _, key := range keys {
			key, value := key, values[key]
			name := core.Text{Content: key, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle, TestID: piSettingID(spec.Path) + "-key-" + piStoreKey(key),
				Style:     core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(60), FontFamily: viewkit.MonoFont(), FontSize: viewkit.PanelCaptionSize},
				StyleFunc: ui.Colored(colors.Text)}
			rows = append(rows, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
				name, row(cx, key, value),
				ui.IconButton{Icon: lucide.Trash, Label: apptext.T("删除"), TestID: piSettingID(spec.Path) + "-remove-" + piStoreKey(key),
					Size: 24, IconSize: 13, OnPress: func() { a.deletePiMapEntry(spec.Path, key) }},
			}})
		}
		if len(keys) == 0 {
			rows = append(rows, core.Text{Content: apptext.T("还没有添加条目。"), TestID: piSettingID(spec.Path) + "-empty",
				Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: 18}, StyleFunc: ui.Colored(colors.Faint)})
		}
		addKey := a.piDraft(cx, "add:"+spec.Path+":key", "")
		rows = append(rows, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
			core.Input{Value: addKey.Get, OnChange: addKey.Set, Placeholder: apptext.T(keyLabel), Label: apptext.T(keyLabel),
				TestID: piSettingID(spec.Path) + "-new-key", Style: piSettingFieldStyle(colors)},
			ui.Button{Text: apptext.T("添加"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: piSettingID(spec.Path) + "-add",
				Disabled: func() bool { return strings.TrimSpace(addKey.Get()) == "" }, OnPress: func() {
					key := strings.TrimSpace(addKey.GetUntracked())
					if key == "" {
						return
					}
					a.setPiMapEntry(spec.Path, key, piMapEntryDefault(spec.Path))
					addKey.Set("")
				}},
		}})
		return core.View{Style: core.Style{Width: core.Pt(246), MaxWidth: core.Pct(100), Gap: 6}, Children: []core.Node{
			core.View{Style: core.Style{Gap: 6}, Children: rows},
			core.Text{Content: apptext.T(hint), Style: core.Style{FontSize: viewkit.PanelMicroSize, LineHeight: 16}, StyleFunc: ui.Colored(colors.Faint)},
		}}
	})
}

func piMapEntryDefault(path string) any {
	switch path {
	case "modelThinkingLevels":
		return "medium"
	case "thinkingBudgets":
		return 0
	case "compaction.modelOverrides":
		return map[string]any{}
	}
	return ""
}

func (a *app) setPiMapEntry(path, key string, value any) {
	next := map[string]any{}
	if current, ok := a.piSettingValue(path).(map[string]any); ok {
		for k, v := range current {
			next[k] = v
		}
	}
	next[key] = piClone(value)
	a.setPiSetting(path, next)
}

func (a *app) deletePiMapEntry(path, key string) {
	current, ok := a.piSettingValue(path).(map[string]any)
	if !ok {
		return
	}
	next := make(map[string]any, len(current))
	for k, v := range current {
		if k != key {
			next[k] = v
		}
	}
	a.setPiSetting(path, next)
}

func piThinkingOptions() []ui.Option[string] {
	options := make([]ui.Option[string], 0, 7)
	for _, choice := range piThinkingChoices() {
		options = append(options, ui.Option[string]{Value: choice.Key, Label: apptext.T(choice.Label)})
	}
	return options
}

func piSettingFieldStyle(colors ui.Colors) core.Style {
	return core.Style{Width: core.Pt(246), MaxWidth: core.Pct(100), Height: core.Pt(viewkit.PanelControlSize), Padding: core.Symmetric(0, 8),
		FontSize: viewkit.PanelCaptionSize, Color: colors.Text(), Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(),
		CornerRadius: 6}
}

func piStoreKey(key string) string {
	return strings.NewReplacer("/", "-", ".", "-", " ", "-", "\\", "-").Replace(key)
}

func piStringSlice(value any) []string {
	switch list := value.(type) {
	case []string:
		return list
	case []any:
		out := make([]string, 0, len(list))
		for _, item := range list {
			text, _ := item.(string)
			out = append(out, text)
		}
		return out
	}
	return nil
}
