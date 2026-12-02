//go:build !js && !android && !ios

package workbench

// The settings window: a rail of sections beside the section's rows. Each
// row says what it is in a line and why in a quieter one, and the control
// sits at its end, so a section reads top to bottom.

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// settingsModels follows the user's tasks instead of configuration file names.
func (a *app) settingsModels() core.Node {
	h := a.providerManagerState()
	return core.View{Style: ui.FillRest.Merge(core.Style{Gap: 10}), Children: []core.Node{
		ui.Tabs[string]{Variant: ui.TabsUnderline, Size: ui.SizeSmall, Label: apptext.T("模型与供应商"), TestID: "models-settings-tabs", Value: h.page.Get, OnChange: a.selectModelSettingsPage, Options: []ui.Option[string]{
			{Value: "providers", Label: apptext.T("供应商与模型"), TestID: "models-tab-providers"}, {Value: "tools", Label: apptext.T("默认与工具模型"), TestID: "models-tab-tools"}, {Value: "usage", Label: apptext.T("用量总览"), TestID: "models-tab-usage"}, {Value: "accounts", Label: apptext.T("账户与目录"), TestID: "models-tab-accounts"},
		}},
		core.Show{When: func() bool { return h.page.Get() == "providers" }, Then: func(cx *core.Scope) core.Node {
			return a.providerWorkspace()
		}},
		core.Show{When: func() bool { return h.page.Get() == "tools" }, Then: func(cx *core.Scope) core.Node {
			return a.providerSettingsPage("settings-content", setGroup("新会话默认模型", core.Text{Content: apptext.T("用于新建 pi 会话；工具模型在下方单独指定。"), Style: core.Style{FontSize: 11, Padding: core.Edges{Bottom: 10}}, StyleFunc: ui.Colored(ui.ColorsOf(cx).Muted)}, a.defaultModelSettings()), a.favoriteModelSettings(), a.toolModelsGroup())
		}},
		core.Show{When: func() bool { return h.page.Get() == "usage" }, Then: func(cx *core.Scope) core.Node {
			return a.providerUsageOverview()
		}},
		core.Show{When: func() bool { return h.page.Get() == "accounts" }, Then: func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			return a.providerSettingsPage("settings-content",
				ui.Text(apptext.T("账户与模型目录"), viewkit.PanelTitleSize, ui.Semibold, colors.Text),
				core.Text{Content: apptext.T("独立账户可使用不同的查询凭据；各供应商的余额或套餐查询请在“供应商与模型”中设置。"), Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: viewkit.PanelLineHeight}, StyleFunc: ui.Colored(colors.Muted)},
				a.balanceAccountsSettings(),
				core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: viewkit.PanelGap, MinWidth: core.Pt(0)}, Children: []core.Node{
					core.View{Style: core.Style{FlexBasis: core.Pt(320), FlexGrow: 1, MinWidth: core.Pt(0)}, Children: []core.Node{a.tokenDanceGroup()}},
					core.View{Style: core.Style{FlexBasis: core.Pt(320), FlexGrow: 1, MinWidth: core.Pt(0)}, Children: []core.Node{a.modelCatalogSettings()}},
				}},
			)
		}},
	}}
}

func (a *app) providerSettingsPage(testID string, content ...core.Node) core.Node {
	return core.Scroll{TestID: testID, Style: ui.FillRest, Children: []core.Node{
		core.View{Style: core.Style{Gap: viewkit.PanelGap, MinWidth: core.Pt(0), Padding: core.Edges{Top: 6, Bottom: viewkit.PanelInset, Right: viewkit.PanelInset}}, Children: content},
	}}
}

func (a *app) favoriteModelSettings() core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		var favRows []core.Node
		favKeys := a.favModels.Get()
		for i, key := range favKeys {
			key := key
			provider, id, _ := strings.Cut(key, "/")
			last := i == len(favKeys)-1
			favRows = append(favRows, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Height: core.Pt(32),
				Padding: core.Symmetric(2, 2)}, Children: []core.Node{
				ui.Icon(lucide.Star, 11, colors.Text),
				ui.Text(provider, 10, ui.Regular, colors.Faint),
				core.Text{Content: id, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
					Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 12}, StyleFunc: ui.Colored(colors.Text)},
				arrowButton(lucide.ChevronUp, "上移", func() { a.moveFavourite(key, -1) }),
				arrowButton(lucide.ChevronDown, "下移", func() {
					if !last {
						a.moveFavourite(key, 1)
					}
				}),
				core.View{OnPress: func(core.PressEvent) {
					a.toggleFavModel(modelInfo{Provider: provider, ID: id})
				}, Role: core.RoleButton, Label: apptext.T("取消收藏 ") + id,
					StyleFunc: func() core.Style {
						return core.Style{Width: core.Pt(22), Height: core.Pt(22), CornerRadius: 5, AlignItems: core.AlignCenter,
							JustifyContent: core.JustifyCenter, Hover: &core.Style{Background: colors.Hover()}}
					},
					Children: []core.Node{ui.Icon(lucide.X, 11, colors.Faint)}},
			}})
		}
		if len(favRows) == 0 {
			favRows = append(favRows, core.Text{Content: apptext.T("在供应商的模型管理中点“收藏”，或在输入框的模型菜单里点星标；可在这里调整顺序。"),
				Style: core.Style{FontSize: 11, LineHeight: 16, Padding: core.Symmetric(4, 2)}, StyleFunc: ui.Colored(colors.Faint)})
		}
		return setGroup("常用模型", core.View{Style: core.Style{Gap: 1}, Children: favRows})
	})
}
