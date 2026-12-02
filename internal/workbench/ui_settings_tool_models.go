//go:build !js && !android && !ios

package workbench

import (
	"strconv"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// toolModelsGroup keeps controls mounted while choices or catalogs change.
func (a *app) toolModelsGroup() core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		providerOptions := func() []ui.Option[string] {
			var options []ui.Option[string]
			for _, p := range a.providers.Get() {
				if len(p.Models) > 0 {
					options = append(options, ui.Option[string]{Value: p.ID, Label: p.ID})
				}
			}
			return options
		}
		tools := []struct{ ID, Name, Help string }{
			{"commit", "提交摘要", "按暂存改动生成一条提交说明，写进提交框。"}, {"prompt", "提示词增强", "把输入框里的草稿改写得更清楚、更具体。"}, {"predict", "输入预测", "在输入框里续写草稿的下一句。"}, {"translate", "文本翻译", "翻译窗口使用的供应商与模型。"},
		}
		var rows []core.Node
		for _, entry := range tools {
			tool := entry
			choice := func() toolModelCfg {
				a.toolRev.Get()
				return a.cfg.ToolModels[tool.ID]
			}
			rows = append(rows, core.View{TestID: "tool-" + tool.ID + "-card", Style: core.Style{Gap: 8, Padding: core.All(viewkit.PanelInset), FlexBasis: core.Pt(320), FlexGrow: 1, MinWidth: core.Pt(0), CornerRadius: 8, BorderWidth: 1}, StyleFunc: func() core.Style { return core.Style{Background: colors.Surface(), BorderColor: colors.Line()} }, Children: []core.Node{
				ui.Text(apptext.T(tool.Name), 12, ui.Medium, colors.Text),
				core.Text{Content: apptext.T(tool.Help), Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
				ui.Select[string]{OptionsFunc: func() []ui.Option[string] {
					options := providerOptions()
					selected := choice().Provider
					for _, option := range options {
						if option.Value == selected {
							return options
						}
					}
					if selected != "" {
						options = append(options, ui.Option[string]{Value: selected, Label: selected})
					}
					return options
				}, Value: func() string { return choice().Provider }, Placeholder: apptext.T("不启用：选择供应商后开启"), Label: apptext.T("供应商"), TestID: "tool-" + tool.ID + "-provider", Searchable: true, SearchPlaceholder: apptext.T("搜索供应商"), Style: core.Style{Width: core.Pct(100)}, OnClear: func() { a.setToolModel(tool.ID, "", "") }, OnChange: func(provider string) {
					model := ""
					for _, p := range a.providers.GetUntracked() {
						if p.ID == provider && len(p.Models) > 0 {
							model = p.Models[0].ID
							break
						}
					}
					a.setToolModel(tool.ID, provider, model)
				}},
				a.toolModelSelect(cx, tool.ID, choice),
				ui.Button{Text: apptext.T("停用此工具"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "tool-" + tool.ID + "-clear", Disabled: func() bool { return choice().Provider == "" }, OnPress: func() { a.setToolModel(tool.ID, "", "") }},
			}})
		}
		rows = append(rows, core.Show{When: func() bool { return len(providerOptions()) == 0 }, Then: func(*core.Scope) core.Node {
			return ui.Text(apptext.T("请先添加供应商和模型，再为工具选择模型。"), 11, ui.Regular, colors.Muted)
		}})
		return core.View{Style: core.Style{Gap: viewkit.PanelGap}, Children: []core.Node{
			ui.Text(apptext.T("工具模型"), viewkit.PanelTextSize, ui.Semibold, colors.Text),
			core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: viewkit.PanelGap, MinWidth: core.Pt(0)}, Children: rows},
			setGroup("提示词增强模板", setRow("提示词增强模板", "桌面与手机共用增强指令；可编辑或恢复默认。", ui.Button{Text: apptext.T("编辑模板…"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "settings-prompt-template", OnPress: a.openPromptTemplate})),
		}}
	})
}

// toolModelSelect uses model IDs as values so catalog reordering cannot
// change a selection. Missing catalog entries retain their saved identity.
func (a *app) toolModelSelect(cx *core.Scope, tool string, choice func() toolModelCfg) core.Node {
	colors := ui.ColorsOf(cx)
	items := func() []base.SelectItem {
		cfg := choice()
		var out []base.SelectItem
		found := false
		for _, p := range a.providers.Get() {
			if p.ID != cfg.Provider {
				continue
			}
			for _, m := range p.Models {
				name := m.Name
				if name == "" {
					name = m.ID
				}
				out = append(out, base.SelectItem{Value: m.ID, Title: name + "\n" + m.ID})
				found = found || m.ID == cfg.Model
			}
		}
		if cfg.Model != "" && !found {
			out = append(out, base.SelectItem{Value: cfg.Model, Title: cfg.Model})
		}
		return out
	}
	name := func() string {
		selected := choice().Model
		if selected == "" {
			return apptext.T("选择模型")
		}
		for _, item := range items() {
			if item.Value == selected {
				name, _, _ := strings.Cut(item.Title, "\n")
				return name
			}
		}
		return selected
	}
	return base.Select{
		TestID: "tool-" + tool + "-model", Label: apptext.T("模型"), Items: items,
		Value: func() *string {
			if model := choice().Model; model != "" {
				return &model
			}
			return nil
		}, Disabled: func() bool { return choice().Provider == "" },
		OnChange: func(model *string) {
			if model != nil {
				a.setToolModel(tool, a.cfg.ToolModels[tool].Provider, *model)
			}
		},
		Searchable: func() bool { return true }, SearchPlaceholder: apptext.T("搜索模型名称或 ID"), SearchLabel: apptext.T("搜索模型名称或 ID"),
		SearchField: func(in core.Input) core.Node {
			in.TestID = "tool-" + tool + "-model-search"
			return ui.Input(in)
		},
		RootStyle: core.Style{Width: core.Pct(100), MinWidth: core.Pt(0)},
		Style:     core.Style{CornerRadius: 6, BorderWidth: 1, MinWidth: core.Pt(0)},
		StyleFunc: func() core.Style {
			return core.Style{Background: colors.Surface(), BorderColor: colors.Line(), FocusVisible: ui.FocusRing(cx, 2)}
		},
		Trigger: core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Padding: core.All(8)}, Children: []core.Node{
			core.Text{ContentFunc: name, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle, Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 12}, StyleFunc: ui.Colored(colors.Text)},
			ui.Icon(lucide.ChevronDown, 12, colors.Muted),
		}},
		Tooltip: core.Text{ContentFunc: func() string { return choice().Model }},
		Offset:  4, Margin: 8, PopupStyleFunc: func() core.Style { return a.menuCard(cx) },
		ListStyle: core.Style{MaxHeight: core.Pt(320)}, SearchStyle: core.Style{Padding: core.All(6)},
		Empty:     ui.Text(apptext.T("选择模型"), 12, ui.Regular, colors.Muted),
		ItemStyle: core.Style{Padding: core.Symmetric(8, 10), CornerRadius: 5},
		ItemStyleFunc: func() core.Style {
			return core.Style{Hover: &core.Style{Background: colors.Hover()}, Focus: &core.Style{Background: colors.Hover()}, Selected: &core.Style{Background: colors.Hover()}}
		},
		RenderItem: func(e base.SelectEntry) core.Node {
			name, id, _ := strings.Cut(e.Title, "\n")
			return core.View{TestID: "tool-" + tool + "-model-" + strconv.Itoa(e.Index), Style: core.Style{Gap: 3, MinWidth: core.Pt(0)}, Children: []core.Node{
				core.Text{Content: name, MaxLines: 2, Style: core.Style{FontSize: 12}, StyleFunc: ui.Colored(colors.Text)},
				core.Text{Content: id, MaxLines: 2, EllipsizeMode: core.EllipsizeMiddle, Style: core.Style{FontSize: 10}, StyleFunc: ui.Colored(colors.Muted)},
			}}
		},
	}
}
