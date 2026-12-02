//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) openProviderWorkspace(id, tab string) {
	h := a.providerManagerState()
	if a.providerOpen.GetUntracked() && h.embedded.GetUntracked() && a.providerID.GetUntracked() == id {
		a.selectProviderTab(tab)
		return
	}
	a.withProviderDraft(func() {
		a.loadProviderSection(id, tab, nil)
		h.embedded.Set(true)
	})
}

// A successful create, rename or clone returns to the caller's editor surface.
func (a *app) reloadProviderSection(id, tab string) {
	h := a.providerManagerState()
	embedded := h.embedded.GetUntracked()
	a.loadProviderSection(id, tab, nil)
	h.embedded.Set(embedded)
}

func (a *app) selectModelSettingsPage(page string) {
	h := a.providerManagerState()
	if h.page.GetUntracked() == page {
		return
	}
	if a.providerOpen.GetUntracked() && h.embedded.GetUntracked() {
		a.withProviderDraft(func() {
			a.dismissProviderManager()
			h.page.Set(page)
		})
		return
	}
	h.page.Set(page)
}

func (a *app) providerWorkspace() core.Node {
	h := a.providerManagerState()
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		return core.Scroll{TestID: "settings-content", Style: ui.FillRest.Merge(core.Style{MinHeight: core.Pt(0)}), Children: []core.Node{
			core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0), MinHeight: core.Pt(0), Gap: viewkit.PanelGap, Padding: core.Edges{Right: viewkit.PanelInset}}, StyleFunc: func() core.Style {
				// Idle workspaces and editor forms grow naturally; model lists keep their own viewport.
				if !a.providerOpen.Get() || !h.embedded.Get() || h.tab.Get() == "connection" || h.tab.Get() == "usage" || (h.tab.Get() == "models" && (h.modelForm.Get() || h.modelAdvancedOpen.Get())) {
					return core.Style{}
				}
				return core.Style{Height: core.Pct(100), FlexShrink: 1}
			}, Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
					ui.Input{Value: a.providerQuery.Get, OnChange: func(v string) { a.providerQuery.Set(v); h.providerLimit.Set(30) }, Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0)}, Placeholder: apptext.T("搜索供应商名称、协议或地址"), Label: apptext.T("筛选供应商"), TestID: "provider-filter"},
					ui.Button{Text: apptext.T("添加供应商"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "provider-add", OnPress: func() { a.openProviderWorkspace("", "connection") }},
				}},
				a.providerBatchActions(),
				core.View{TestID: "provider-workspace", Style: ui.FillRest.Merge(core.Style{Direction: core.Row, MinHeight: core.Pt(0), MinWidth: core.Pt(0), Gap: viewkit.PanelGap}), StyleFunc: func() core.Style {
					if !a.providerOpen.Get() || !h.embedded.Get() {
						height := core.Pt(4 * viewkit.PanelControlSize * core.Points(max(1, cx.Env().FontScale())))
						return core.Style{Height: height, MinHeight: height}
					}
					return core.Style{}
				}, Children: []core.Node{
					core.Scroll{TestID: "provider-sidebar", Style: core.Style{Width: core.Pct(32), MaxWidth: core.Pt(320), MinWidth: core.Pt(184), Height: core.Pct(100), MinHeight: core.Pt(0)}, Children: []core.Node{
						core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset, Bottom: viewkit.PanelInset}}, Children: []core.Node{a.configuredProviderCards()}},
					}},
					core.View{Style: ui.FillRest.Merge(core.Style{MinWidth: core.Pt(0), MinHeight: core.Pt(0), Padding: core.All(viewkit.PanelInset), CornerRadius: 10, BorderWidth: 1}), StyleFunc: func() core.Style { return core.Style{Background: colors.Surface(), BorderColor: colors.Line()} }, Children: []core.Node{
						core.Dynamic(func(cx *core.Scope) core.Node {
							if a.providerOpen.Get() && h.embedded.Get() && h.transfer.Get() == "" && a.providerID.Get() != "" {
								return core.View{TestID: "provider-dialog", Style: ui.FillRest.Merge(core.Style{MinWidth: core.Pt(0), MinHeight: core.Pt(0)}), Children: []core.Node{a.providerManagerContent(cx)}}
							}
							return core.View{TestID: "provider-workspace-empty", Style: ui.FillRest.Merge(core.Style{AlignItems: core.AlignCenter, JustifyContent: core.JustifyCenter, Gap: viewkit.PanelGap, MinWidth: core.Pt(0)}), Children: []core.Node{
								ui.Icon(lucide.Boxes, 32, colors.Faint),
								core.Text{Content: apptext.T("选择左侧供应商，管理连接、模型和用量。"), TestID: "provider-workspace-guidance", Style: core.Style{FontSize: viewkit.PanelTextSize, LineHeight: viewkit.PanelLineHeight}, StyleFunc: ui.Colored(colors.Muted)},
							}}
						}),
					}},
				}},
				core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 8}, Children: []core.Node{
					ui.Button{Text: apptext.T("管理 pi 登录与密钥"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "models-manage-credentials", OnPress: func() { a.openSettingsSection("credentials") }},
					ui.Button{Text: apptext.T("高级：编辑 models.json"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "models-json-edit", OnPress: func() { a.openPiConfigFile("models.json") }},
				}},
			}},
		}}
	})
}
