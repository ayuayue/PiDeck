//go:build !js && !android && !ios

package workbench

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) providerDialog() core.Node {
	h := a.providerManagerState()
	return core.Dynamic(func(cx *core.Scope) core.Node {
		if h.transfer.Get() != "" {
			return a.providerTransferDialog(cx)
		}
		id := a.providerID.Get()
		seq := h.loadSeq
		if id == "" {
			return a.providerCreateDialog(cx)
		}
		if h.embedded.Get() {
			return nil
		}
		return ui.Dialog{Open: a.providerOpen.Get, OnOpenChange: func(open bool, _ base.Reason) {
			if !open && h.loadSeq == seq && h.transfer.GetUntracked() == "" && a.providerID.GetUntracked() == id {
				a.closeProviderManager()
			}
		}, TestID: "provider-dialog",
			Style: core.Style{Width: core.Pct(90), MaxWidth: core.Pt(880), Height: core.Pt(700), MaxHeight: core.Pct(92)}, Children: []core.Node{a.providerManagerContent(cx)}}
	})
}

func (a *app) providerManagerContent(cx *core.Scope) core.Node {
	h := a.providerManagerState()
	colors := ui.ColorsOf(cx)
	var content core.Node
	if h.loading.Get() {
		label := apptext.T("正在读取供应商配置…")
		content = core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
			viewkit.ActivityIndicator(viewkit.PanelDetailIconSize, func() string { return label }, "provider-load-progress", a.reduceEffects.Get),
			ui.Text(label, viewkit.PanelTextSize, ui.Regular, colors.Muted),
		}}
	} else {
		switch h.tab.Get() {
		case "models":
			content = a.providerModelsPanel(cx)
		case "usage":
			content = a.providerUsagePanel(cx)
		default:
			content = a.providerConnectionPanel(cx)
		}
	}
	scroll := core.Scroll{TestID: "provider-scroll", Style: ui.FillRest.Merge(core.Style{MinHeight: core.Pt(0), MinWidth: core.Pt(0)}), Children: []core.Node{core.View{Style: core.Style{Gap: viewkit.PanelGap, MinWidth: core.Pt(0), Padding: core.Edges{Top: 4, Right: viewkit.PanelInset, Bottom: viewkit.PanelInset}}, Children: []core.Node{content}}}}
	// Keep the list's offset separate from the shorter editor forms.
	if !h.loading.Get() && h.tab.Get() == "models" && !h.modelForm.Get() && !h.modelAdvancedOpen.Get() {
		scroll = a.scrollStashFor("providerModels:list").Bind(cx, scroll)
	}
	tabs := []ui.Option[string]{
		{Value: "connection", Label: apptext.T("连接设置"), Icon: lucide.Settings2, TestID: "provider-tab-connection"},
		{Value: "models", Label: apptext.T("模型管理"), Icon: lucide.Boxes, TestID: "provider-tab-models"},
		{Value: "usage", Label: apptext.T("用量查询"), Icon: lucide.ChartNoAxesCombined, TestID: "provider-tab-usage"},
	}
	for i := range tabs {
		tab := &tabs[i]
		tab.Content = core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, FlexShrink: 1, MinWidth: core.Pt(0)}, Children: []core.Node{
			ui.Icon(tab.Icon, viewkit.PanelDetailIconSize, ui.Inherited),
			core.Text{Content: tab.Label, MaxLines: 1, EllipsizeMode: core.EllipsizeTail, Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0)}},
		}}
	}
	children := []core.Node{
		core.View{Style: core.Style{Gap: 4, MinWidth: core.Pt(0)}, Children: []core.Node{
			core.Text{ContentFunc: a.providerID.Get, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle, Style: core.Style{FontSize: viewkit.PanelTitleSize, FontWeight: ui.Semibold, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)},
			core.Text{ContentFunc: func() string { return providerLabel(a.providerAPI.Get()) + endpointHostSuffix(a.providerBase.Get()) }, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle, Style: core.Style{FontSize: viewkit.PanelCaptionSize, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Muted)},
		}},
		ui.Tabs[string]{Variant: ui.TabsSegmented, Equal: true, Size: ui.SizeSmall, Label: apptext.T("供应商管理"), TestID: "provider-tabs", Value: h.tab.Get, OnChange: a.selectProviderTab, Options: tabs},
	}
	if h.tab.Get() == "models" && (h.modelForm.Get() || h.modelAdvancedOpen.Get()) {
		children = append(children, a.providerModelEditorHeader(cx))
	}
	children = append(children, scroll, core.Show{When: func() bool { return h.problem.Get() != "" }, Then: func(cx *core.Scope) core.Node {
		return core.Scroll{TestID: "provider-error-scroll", Style: core.Style{FlexShrink: 1, MinHeight: core.Pt(0), MinWidth: core.Pt(0)}, StyleFunc: func() core.Style {
			line := viewkit.PanelLineHeight * core.Points(max(1, cx.Env().FontScale()))
			return core.Style{MinHeight: core.Pt(line), MaxHeight: core.Pt(3 * line)}
		}, Children: []core.Node{core.View{Style: core.Style{MinWidth: core.Pt(0), Padding: core.Edges{Right: viewkit.PanelInset}}, Children: []core.Node{
			core.Text{ContentFunc: h.problem.Get, TestID: "provider-error", Style: core.Style{FontSize: viewkit.PanelCaptionSize, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Danger)},
		}}}}
	}})
	children = append(children, a.providerDialogFooter(cx))
	return core.View{Style: ui.FillRest.Merge(core.Style{MinWidth: core.Pt(0), MinHeight: core.Pt(0), Gap: viewkit.PanelGap}), Children: children}
}

func (a *app) selectProviderTab(value string) {
	h := a.providerManagerState()
	if h.busy.GetUntracked() {
		return
	}
	if h.usage != nil && h.usage.refreshTimer != nil {
		h.usage.refreshTimer.Stop()
	}
	h.problem.Set("")
	h.tab.Set(value)
}

func (a *app) providerModelEditorHeader(cx *core.Scope) core.Node {
	h := a.providerManagerState()
	colors := ui.ColorsOf(cx)
	title, id := apptext.T("添加模型"), a.providerModelEditing.Get()
	backID, onBack := "provider-model-cancel", a.cancelProviderModel
	if id != "" {
		title = apptext.T("编辑模型")
	}
	if h.modelAdvancedOpen.Get() && h.modelAdvanced != nil {
		title, id = apptext.T("高级设置"), h.modelAdvanced.id
		backID, onBack = "provider-model-advanced-cancel", a.cancelProviderModelAdvanced
	}
	labels := []core.Node{core.Text{Content: title, MaxLines: 1, EllipsizeMode: core.EllipsizeTail, Style: core.Style{FontSize: viewkit.PanelTextSize, FontWeight: ui.Semibold, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)}}
	if id != "" {
		labels = append(labels, core.Text{Content: id, TestID: "provider-model-editor-id", MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle, Style: core.Style{FontSize: viewkit.PanelMicroSize, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Muted)})
	}
	return core.View{TestID: "provider-model-editor-header", Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: viewkit.PanelGap, MinWidth: core.Pt(0), Padding: core.Edges{Right: viewkit.PanelInset}}, Children: []core.Node{
		viewkit.WrappingButton(ui.Button{Text: apptext.T("返回模型列表"), Icon: lucide.ArrowLeft, Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: backID, Disabled: h.busy.Get, OnPress: onBack}),
		core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, FlexBasis: core.Pct(35), MinWidth: core.Pt(0), Gap: 2}, Children: labels},
	}}
}

func providerFormField(label, help string, input core.Node) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		nodes := []core.Node{core.Text{Content: apptext.T(label), Style: core.Style{FontSize: 12, FontWeight: ui.Medium}}, input}
		if help != "" {
			nodes = append(nodes, core.Text{Content: apptext.T(help), Style: core.Style{FontSize: 10.5}, StyleFunc: ui.Colored(ui.ColorsOf(cx).Muted)})
		}
		return core.View{Style: core.Style{Gap: 5}, Children: nodes}
	})
}

func (a *app) providerConnectionPanel(cx *core.Scope) core.Node {
	h := a.providerManagerState()
	colors := ui.ColorsOf(cx)
	input := func(label, id string, value *core.Signal[string], masked bool) core.Node {
		return ui.Input{Value: value.Get, OnChange: func(s string) { value.Set(s); h.dirty.Set(true) }, Label: apptext.T(label), Masked: masked, TestID: id, Disabled: h.busy.Get,
			StyleFunc: func() core.Style {
				return core.Style{Height: core.Pt(max(ui.ButtonHeight, viewkit.PanelLineHeight*core.Points(max(1, cx.Env().FontScale()))+2))}
			}}
	}
	return core.View{Style: core.Style{Gap: 14}, Children: []core.Node{
		providerFormField("接口协议", "与供应商文档中的接口保持一致；不确定时先选 OpenAI Chat Completions。", ui.Select[string]{Label: apptext.T("接口协议"), TestID: "provider-api", Value: a.providerAPI.Get, OnChange: func(s string) { a.providerAPI.Set(s); h.dirty.Set(true) }, OptionsFunc: func() []ui.Option[string] { return providerAPIOptions(a.providerAPI.Get()) }, Searchable: true, Disabled: h.busy.Get, Style: core.Style{Width: core.Pct(100)}}),
		providerFormField("接口地址（Base URL）", "填写 API 根地址，例如 https://api.example.com/v1，不要填写聊天接口完整路径。", input("接口地址", "provider-base", a.providerBase, false)),
		providerFormField("API Key", "可填密钥、环境变量名，或以 ! 开头的命令；留空时沿用 pi 的登录凭据。", input("API Key", "provider-key", a.providerKeySig, true)),
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
			ui.Button{Text: apptext.T("测试连接"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "provider-test", OnPress: a.testProvider, Disabled: h.loading.Get, Busy: h.testBusy.Get},
			core.Text{ContentFunc: a.providerTest.Get, TestID: "provider-test-result", Style: core.Style{FontSize: 11, FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Muted)},
		}},
		ui.Checkbox{Text: apptext.T("显示高级连接选项"), TestID: "provider-advanced", Checked: h.advanced.Get, OnChange: h.advanced.Set},
		core.Show{When: h.advanced.Get, Then: func(cx *core.Scope) core.Node {
			return core.View{Style: core.Style{Gap: 14}, Children: []core.Node{
				providerFormField("自定义请求头（JSON）", "通常留空；可按供应商要求配置 User-Agent 等请求头。不要添加换行。", ui.Input{Value: h.headers.Get, OnChange: func(s string) { h.headers.Set(s); h.dirty.Set(true) }, Label: apptext.T("自定义请求头"), TestID: "provider-headers", Multiline: true, Style: core.Style{Height: core.Pt(92)}}),
				core.Text{Content: apptext.T("供应商级兼容性：默认继承 pi 判断；仅在供应商文档要求时覆盖。"), Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
				a.providerCompatFields(),
				a.providerRenameFields(),
			}}
		}},
	}}
}

func providerAPIOptions(current string) []ui.Option[string] {
	options := []ui.Option[string]{
		{Value: "openai-completions", Label: "OpenAI Chat Completions"}, {Value: "openai-responses", Label: "OpenAI Responses"}, {Value: "anthropic-messages", Label: "Anthropic Messages"}, {Value: "google-generative-ai", Label: "Google Gemini"}, {Value: "google-gemini-cli", Label: "Google Gemini CLI"}, {Value: "google-vertex", Label: "Google Vertex AI"}, {Value: "azure-openai-responses", Label: "Azure OpenAI Responses"}, {Value: "amazon-bedrock", Label: "Amazon Bedrock"}, {Value: "openai-codex-responses", Label: "OpenAI Codex Responses"},
	}
	if current == "" {
		options = append([]ui.Option[string]{{Value: "", Label: apptext.T("继承内置配置")}}, options...)
	} else {
		found := false
		for _, o := range options {
			if o.Value == current {
				found = true
				break
			}
		}
		if !found {
			options = append(options, ui.Option[string]{Value: current, Label: current})
		}
	}
	return options
}

func (a *app) providerCompatFields() core.Node {
	h := a.providerManagerState()
	return compatibilityFields("provider-compat-", h.compatRev, func() map[string]bool { return h.compat }, func(flag, mode string) {
		if h.compat == nil {
			h.compat = map[string]bool{}
		}
		if mode == "" {
			delete(h.compat, flag)
		} else {
			h.compat[flag] = mode == "on"
		}
		h.dirty.Set(true)
	})
}

func (a *app) providerDialogFooter(cx *core.Scope) core.Node {
	h := a.providerManagerState()
	colors := ui.ColorsOf(cx)
	tab := h.tab.Get()
	actions := []core.Node{
		viewkit.WrappingButton(ui.Button{Text: apptext.T("关闭管理面板"), Variant: ui.ButtonGhost, TestID: "provider-cancel", OnPress: a.closeProviderManager, Disabled: h.busy.Get}),
		core.Show{When: h.busy.Get, Then: func(*core.Scope) core.Node {
			return viewkit.ActivityIndicator(viewkit.PanelMicroSize, func() string { return apptext.T("正在保存…") }, "provider-save-progress", a.reduceEffects.Get)
		}},
		core.Text{ContentFunc: func() string {
			if h.busy.Get() {
				return apptext.T("正在保存…")
			}
			if h.dirty.Get() || h.modelDirty.Get() || (h.usage != nil && h.usage.dirty.Get()) {
				return apptext.T("有未保存的更改")
			}
			return ""
		}, Style: core.Style{FontSize: 10.5}, StyleFunc: ui.Colored(colors.Muted)}, core.View{Style: core.Style{FlexGrow: 1}}}
	if tab == "connection" {
		actions = append(actions, viewkit.WrappingButton(ui.Button{Text: apptext.T("保存连接"), Variant: ui.ButtonPrimary, TestID: "provider-save", Disabled: func() bool { return h.loading.Get() || h.busy.Get() }, OnPress: a.saveProvider}))
	}
	if tab == "models" && h.modelAdvancedOpen.Get() {
		actions = append(actions, viewkit.WrappingButton(ui.Button{Text: apptext.T("保存高级设置"), Variant: ui.ButtonPrimary, TestID: "provider-model-advanced-save", Disabled: h.busy.Get, OnPress: a.saveProviderModelAdvanced}))
	}
	if tab == "models" && h.modelForm.Get() && !h.modelAdvancedOpen.Get() {
		actions = append(actions, viewkit.WrappingButton(ui.Button{Text: apptext.T("保存模型"), Variant: ui.ButtonPrimary, TestID: "provider-model-save", Disabled: h.busy.Get, OnPress: a.saveProviderModel}))
	}
	if tab == "usage" {
		actions = append(actions, viewkit.WrappingButton(ui.Button{Text: apptext.T("保存用量配置"), Variant: ui.ButtonPrimary, TestID: "provider-usage-save", Disabled: func() bool { return h.loading.Get() || h.busy.Get() || h.usage == nil }, OnPress: a.saveProviderUsage}))
	}
	return core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 8}, Children: actions}
}

func providerLabel(api string) string {
	for _, o := range providerAPIOptions(api) {
		if o.Value == api {
			return o.Label
		}
	}
	return strings.TrimSpace(api)
}
