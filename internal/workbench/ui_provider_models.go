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

func (a *app) providerModelsPanel(cx *core.Scope) core.Node {
	h := a.providerManagerState()
	colors := ui.ColorsOf(cx)
	if !h.configured {
		return core.View{Style: core.Style{Gap: 10}, Children: []core.Node{ui.Text(apptext.T("先保存连接设置，再添加或修改模型。"), 12, ui.Regular, colors.Muted), ui.Button{Text: apptext.T("前往连接设置"), TestID: "provider-models-setup", OnPress: func() { h.tab.Set("connection") }}}}
	}
	return core.Func(func(cx *core.Scope) core.Node {
		search := core.NewHolder(cx, func(*core.Scope) core.Node {
			return ui.Input{Value: h.modelQuery.Get, OnChange: func(s string) { h.modelQuery.Set(s); h.modelLimit.Set(30) }, Label: apptext.T("搜索已配置模型"), Placeholder: apptext.T("搜索模型名称或 ID"), TestID: "provider-model-filter", StyleFunc: func() core.Style {
				return core.Style{Height: core.Pt(max(ui.ButtonHeight, viewkit.PanelLineHeight*core.Points(max(1, cx.Env().FontScale()))+2))}
			}}
		})
		return core.Dynamic(func(cx *core.Scope) core.Node {
			_ = a.providerModelsRev.Get()
			if h.modelAdvancedOpen.Get() {
				return a.providerModelAdvancedPanel(cx)
			}
			if h.modelForm.Get() {
				return a.providerModelForm(cx)
			}
			id := a.providerID.Get()
			provider := providerInfo{ID: id, Configured: true, Models: append([]modelConfig(nil), a.providerModels...)}
			return core.View{Style: core.Style{Gap: 8, MinWidth: core.Pt(0)}, Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 8}, Children: []core.Node{
					viewkit.WrappingButton(ui.Button{Text: apptext.T("获取模型列表"), Icon: lucide.Download, Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "provider-fetch-models-" + id, OnPress: func() { a.providerCardOpen.Set(id); a.fetchConfiguredProviderModels(id) }, Busy: a.providerFetchBusy.Get}),
					viewkit.WrappingButton(ui.Button{Text: apptext.T("手动添加模型"), Icon: lucide.Plus, Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "provider-model-add-manual-" + id, OnPress: func() { a.resetModelForm(); h.modelForm.Set(true) }}),
					viewkit.WrappingButton(ui.Button{Text: apptext.T("按名称排序"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "provider-model-sort-" + id, Disabled: func() bool { return a.providerModelWriteBusy.Get() || len(a.providerModels) < 2 }, OnPress: func() { a.sortConfiguredProviderModels(id) }}),
				}},
				// Status changes must not remount the active search field. Empty
				// dynamic regions have no gap so the first model stays in view.
				core.View{Children: []core.Node{
					core.Dynamic(func(cx *core.Scope) core.Node {
						var status []core.Node
						if result := a.providerTest.Get(); result != "" {
							status = append(status, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
								core.Show{When: h.testBusy.Get, Then: func(*core.Scope) core.Node {
									return viewkit.ActivityIndicator(viewkit.PanelMicroSize, a.providerTest.Get, "provider-model-test-progress", a.reduceEffects.Get)
								}},
								core.Text{Content: result, TestID: "provider-model-test-result", Style: core.Style{FontSize: viewkit.PanelCaptionSize, MinWidth: core.Pt(0), FlexShrink: 1}, StyleFunc: ui.Colored(colors.Muted)},
							}})
						}
						fetchStatus := a.providerFetchError.Get()
						if a.providerFetchBusy.Get() {
							fetchStatus = apptext.T("正在获取模型列表…")
						}
						if fetchStatus != "" {
							status = append(status, core.Text{Content: fetchStatus, TestID: "provider-fetch-status", Style: core.Style{FontSize: viewkit.PanelCaptionSize}, StyleFunc: ui.Colored(colors.Muted)})
						}
						if len(status) == 0 {
							return nil
						}
						return core.View{Style: core.Style{Gap: 8, Margin: core.Edges{Bottom: 8}}, Children: status}
					}),
					core.Dynamic(func(cx *core.Scope) core.Node {
						if fetched := a.providerFetchedModels.Get(); len(fetched) > 0 {
							return core.View{Style: core.Style{Margin: core.Edges{Bottom: 8}}, Children: []core.Node{a.fetchedModelPicker(provider, fetched)}}
						}
						return nil
					}),
					search.Place(),
				}},
				a.modelBatchActions(provider),
				a.providerManagedModelList(provider),
				core.Text{Content: apptext.T("模型 ID 必须与供应商实际提供的 ID 一致。获取列表后勾选添加，也可以手动填写。"), Style: core.Style{FontSize: viewkit.PanelMicroSize, LineHeight: 18}, StyleFunc: ui.Colored(colors.Muted)},
			}}
		})
	})
}

func (a *app) providerManagedModelList(provider providerInfo) core.Node {
	h := a.providerManagerState()
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		query := strings.ToLower(strings.TrimSpace(h.modelQuery.Get()))
		limit := h.modelLimit.Get()
		fav := a.favModels.Get()
		a.settingsTick()
		var rows []core.Node
		count := 0
		for _, model := range provider.Models {
			m := model
			if query != "" && !strings.Contains(strings.ToLower(m.ID+" "+m.Name), query) {
				continue
			}
			count++
			if count > limit {
				continue
			}
			name := m.Name
			if name == "" {
				name = m.ID
			}
			key := provider.ID + "/" + m.ID
			starred := false
			for _, v := range fav {
				if v == key {
					starred = true
					break
				}
			}
			favLabel := apptext.T("收藏")
			if starred {
				favLabel = apptext.T("取消收藏")
			}
			meta := m.ID
			if m.ContextWindow > 0 {
				meta += " · " + viewkit.Tokens(m.ContextWindow) + apptext.T("上下文")
			}
			if m.Reasoning {
				meta += " · " + apptext.T("推理")
			}
			if m.Images {
				meta += " · " + apptext.T("图片")
			}
			isDefault := a.defaultModel.Provider == provider.ID && a.defaultModel.ID == m.ID
			defaultLabel := apptext.T("设为默认")
			if isDefault {
				defaultLabel = apptext.T("默认模型")
			}
			hideLabel := apptext.T("隐藏模型")
			if a.modelHidden(provider.ID, m.ID) {
				hideLabel = apptext.T("恢复显示")
			}
			rows = append(rows, core.View{TestID: "provider-model-row-" + modelTestToken(m.ID), Style: core.Style{Gap: 4, Padding: core.Symmetric(6, 0), MinWidth: core.Pt(0), Borders: core.Edges{Bottom: 1}}, StyleFunc: func() core.Style { return core.Style{BorderColor: colors.Line()} }, Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 6, MinWidth: core.Pt(0)}, Children: []core.Node{
					ui.Checkbox{Label: name, TestID: "provider-model-select-" + modelTestToken(m.ID), Checked: func() bool { return h.selectedModels.Get()[m.ID] }, OnChange: func(on bool) { selectionSet(h.selectedModels, m.ID, on) }},
					base.Button{TestID: "provider-model-" + m.ID, Label: apptext.T("编辑") + " " + name, OnPress: func(core.PressEvent) { a.editProviderModel(m) }, Style: core.Style{FlexGrow: 1, FlexShrink: 1, FlexBasis: core.Pct(0), MinWidth: core.Pt(0), Gap: 2}, StyleFunc: func() core.Style {
						return core.Style{MinWidth: core.Pt(viewkit.PanelControlSize * core.Points(max(1, cx.Env().FontScale()))), FocusVisible: ui.FocusRing(cx, -2)}
					}, Children: []core.Node{
						core.Text{Content: name, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle, Style: core.Style{FontSize: viewkit.PanelTextSize, FontWeight: ui.Medium, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)},
						core.Text{Content: meta, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle, Style: core.Style{FontSize: viewkit.PanelMicroSize, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Muted)},
					}},
					viewkit.WrappingButton(ui.Button{Text: apptext.T("高级设置"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "provider-model-advanced-" + modelTestToken(m.ID), OnPress: func() { a.openProviderModelAdvanced(m.ID) }}),
					ui.IconButton{Icon: lucide.FlaskConical, Label: apptext.T("测试模型"), Tooltip: func() string {
						return apptext.T("测试模型会发送一次最小请求，可能产生少量费用。")
					}, Size: viewkit.PanelActionSize, IconSize: viewkit.PanelDetailIconSize, TestID: "provider-model-test-" + modelTestToken(m.ID), Disabled: h.testBusy.Get, OnPress: func() { a.testManagedProviderModel(m.ID) }},
					ui.IconButton{Icon: lucide.Star, Label: favLabel, Selected: func() bool { return starred }, Tint: func() core.Color {
						if starred {
							return colors.Accent()
						}
						return colors.Muted()
					}, Size: viewkit.PanelActionSize, IconSize: viewkit.PanelDetailIconSize, TestID: "provider-model-favorite-" + modelTestToken(m.ID), OnPress: func() { a.toggleFavModel(modelInfo{Provider: provider.ID, ID: m.ID, Name: m.Name}) }},
					ui.IconButton{Icon: lucide.Check, Label: defaultLabel, Selected: func() bool { return isDefault }, Tint: func() core.Color {
						if isDefault {
							return colors.Accent()
						}
						return colors.Muted()
					}, Size: viewkit.PanelActionSize, IconSize: viewkit.PanelDetailIconSize, TestID: "provider-model-default-" + modelTestToken(m.ID), Disabled: func() bool { return isDefault }, OnPress: func() {
						a.setDefaultModel(modelChoice{Provider: provider.ID, ID: m.ID})
						a.toast(ui.ToastSuccess, "默认模型已更新", "新建会话将使用这个模型。")
					}},
					ui.IconButton{Icon: lucide.Ellipsis, Label: apptext.T("更多"), Size: viewkit.PanelActionSize, IconSize: viewkit.PanelDetailIconSize, TestID: "provider-model-more-" + modelTestToken(m.ID), OnPress: func() {
						if h.modelActions.GetUntracked() == m.ID {
							h.modelActions.Set("")
						} else {
							h.modelActions.Set(m.ID)
						}
					}},
				}},
				core.Show{When: func() bool { return h.modelActions.Get() == m.ID }, Then: func(cx *core.Scope) core.Node {
					return core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6, AlignItems: core.AlignCenter}, Children: []core.Node{
						ui.IconButton{Icon: lucide.ChevronUp, Label: apptext.T("上移模型"), Size: 24, IconSize: 12, TestID: "provider-model-order-up-" + provider.ID + "-" + modelTestToken(m.ID), Disabled: a.providerModelWriteBusy.Get, OnPress: func() { a.moveConfiguredProviderModel(provider.ID, m.ID, -1) }},
						ui.IconButton{Icon: lucide.ChevronDown, Label: apptext.T("下移模型"), Size: 24, IconSize: 12, TestID: "provider-model-order-down-" + provider.ID + "-" + modelTestToken(m.ID), Disabled: a.providerModelWriteBusy.Get, OnPress: func() { a.moveConfiguredProviderModel(provider.ID, m.ID, 1) }},
						viewkit.WrappingButton(ui.Button{Text: hideLabel, Size: ui.SizeSmall, Variant: ui.ButtonGhost, TestID: "provider-model-hidden-" + modelTestToken(m.ID), OnPress: func() { a.toggleModelHidden(provider.ID, m.ID) }}),
						viewkit.WrappingButton(ui.Button{Text: apptext.T("恢复默认"), Size: ui.SizeSmall, Variant: ui.ButtonGhost, TestID: "provider-model-reset-" + modelTestToken(m.ID), OnPress: func() { a.resetManagedModel(m.ID) }}),
						viewkit.WrappingButton(ui.Button{Text: apptext.T("删除"), Size: ui.SizeSmall, Variant: ui.ButtonGhost, TestID: "provider-model-remove-" + m.ID, Disabled: h.busy.Get, OnPress: func() { a.removeProviderModel(m.ID) }}),
					}}
				}},
			}})
		}
		if count == 0 {
			message := apptext.T("还没有模型。请获取列表或手动添加第一个模型。")
			if query != "" {
				message = apptext.T("没有匹配的模型")
			}
			rows = append(rows, ui.Text(message, 11, ui.Regular, colors.Muted))
		}
		if count > limit {
			rows = append(rows, viewkit.WrappingButton(ui.Button{Text: apptext.T("加载更多（剩余 %d 个）", count-limit), Variant: ui.ButtonGhost, TestID: "provider-model-load-more", OnPress: func() { h.modelLimit.Update(func(n int) int { return n + 30 }) }}))
		}
		return core.View{Style: core.Style{Gap: 2}, Children: rows}
	})
}

func (a *app) providerModelForm(cx *core.Scope) core.Node {
	h := a.providerManagerState()
	colors := ui.ColorsOf(cx)
	advanced := core.NewSignal(cx, false)
	field := func(label, help, id string, value *core.Signal[string]) core.Node {
		return providerFormField(label, help, ui.Input{Value: value.Get, OnChange: func(v string) { value.Set(v); h.modelDirty.Set(true) }, Label: apptext.T(label), TestID: id, Disabled: h.busy.Get, StyleFunc: func() core.Style {
			return core.Style{Height: core.Pt(max(ui.ButtonHeight, viewkit.PanelLineHeight*core.Points(max(1, cx.Env().FontScale()))+2))}
		}})
	}
	return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
		field("模型 ID（必填）", "从供应商模型列表或 API 文档复制，区分大小写。", "provider-model-id", a.providerModelID),
		field("显示名称（可选）", "仅用于界面显示；留空时显示模型 ID。", "provider-model-name", a.providerModelName),
		field("上下文窗口（tokens）", "模型一次能处理的总 token 数；留空沿用默认值。", "provider-model-context", a.providerModelContext),
		field("最大输出（tokens）", "一次回复的最大 token 数；不能超过上下文窗口。", "provider-model-max", a.providerModelMax),
		ui.Checkbox{Text: apptext.T("支持推理 / 思考"), TestID: "provider-model-reasoning", Checked: a.providerModelReasoning.Get, OnChange: func(v bool) { a.providerModelReasoning.Set(v); h.modelDirty.Set(true) }},
		ui.Checkbox{Text: apptext.T("支持图片输入"), TestID: "provider-model-images", Checked: a.providerModelImages.Get, OnChange: func(v bool) { a.providerModelImages.Set(v); h.modelDirty.Set(true) }},
		ui.Checkbox{Text: apptext.T("显示价格与兼容性选项"), TestID: "provider-model-advanced", Checked: advanced.Get, OnChange: advanced.Set},
		core.Show{When: advanced.Get, Then: func(cx *core.Scope) core.Node {
			return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
				ui.Text(apptext.T("价格仅供费用估算，单位为美元 / 百万 tokens；留空表示未配置。"), 11, ui.Regular, colors.Muted),
				field("输入价格", "", "provider-model-cost-in", a.providerModelCostIn), field("输出价格", "", "provider-model-cost-out", a.providerModelCostOut), field("缓存读取价格", "", "provider-model-cost-read", a.providerModelCostRead), field("缓存写入价格", "", "provider-model-cost-write", a.providerModelCostWrite), a.modelCompatEditor(),
			}}
		}},
	}}
}
