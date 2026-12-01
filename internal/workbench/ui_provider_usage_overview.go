//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) providerUsageOverview() core.Node {
	h := a.providerManagerState()
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		var cards []core.Node
		count := 0
		for _, p := range a.providers.Get() {
			if !p.Configured {
				continue
			}
			count++
			if count <= h.providerLimit.Get() {
				cards = append(cards, a.providerQuotaCard(p))
			}
		}
		if count == 0 {
			cards = append(cards, ui.Text(apptext.T("还没有供应商。添加连接后，获取模型列表或手动添加模型，即可开始使用。"), viewkit.PanelTextSize, ui.Regular, colors.Muted))
		}
		if count > h.providerLimit.Get() {
			cards = append(cards, ui.Button{Text: apptext.T("加载更多供应商（剩余 %d 个）", count-h.providerLimit.Get()), TestID: "provider-quota-load-more", OnPress: func() { h.providerLimit.Update(func(n int) int { return n + 30 }) }})
		}
		return a.providerSettingsPage("settings-content",
			core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: viewkit.PanelGap}, Children: []core.Node{
				ui.Text(apptext.T("用量总览"), viewkit.PanelTitleSize, ui.Semibold, colors.Text),
				core.View{Style: core.Style{FlexGrow: 1}},
				ui.Button{Text: apptext.T("查看用量统计"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "models-usage-history", OnPress: func() { a.openSettingsSection("usage") }},
			}},
			core.Text{Content: apptext.T("供应商余额与套餐额度按账户分别显示，不合并不同币种；点击刷新查询最新结果。"), Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: viewkit.PanelLineHeight}, StyleFunc: ui.Colored(colors.Muted)},
			core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignStart, Gap: viewkit.PanelGap, MinWidth: core.Pt(0)}, Children: cards},
		)
	})
}

// Quota cards read the same cached account result as the session usage panel.
// Merely opening settings does not send provider requests.
func (a *app) providerQuotaCard(p providerInfo) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		q := a.quotaFor(p.ID)
		v := q.view.Get()
		status := quotaStatus(v)
		nodes := []core.Node{
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, MinWidth: core.Pt(0)}, Children: []core.Node{
				core.Text{Content: p.ID, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle, Style: core.Style{FontSize: viewkit.PanelTextSize, FontWeight: ui.Semibold, FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)},
				ui.IconButton{Icon: lucide.RefreshCw, Label: apptext.T("刷新"), Size: viewkit.PanelActionSize, IconSize: viewkit.PanelDetailIconSize, TestID: "provider-quota-refresh-" + p.ID, Disabled: func() bool { return q.view.Get().Busy }, OnPress: func() { a.refreshProviderQuota(p.ID, true) }},
			}},
			core.Show{When: func() bool { return v.Result.Summary != "" }, Then: func(cx *core.Scope) core.Node {
				return core.Text{Content: v.Result.Summary, TestID: "provider-quota-summary-" + p.ID, Style: core.Style{FontSize: viewkit.PanelTitleSize, FontWeight: ui.Semibold, LineHeight: 24, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)}
			}},
			core.Text{Content: status, TestID: "provider-quota-status-" + p.ID, Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: 18, MinWidth: core.Pt(0)}, StyleFunc: func() core.Style {
				if v.Problem != "" {
					return core.Style{Color: colors.Danger()}
				}
				return core.Style{Color: colors.Muted()}
			}},
		}
		if v.Problem != "" && !v.Updated.IsZero() {
			nodes = append(nodes, ui.Text(apptext.T("显示上次成功结果（已过期）"), viewkit.PanelCaptionSize, ui.Regular, colors.Muted))
		}
		for _, detail := range v.Result.Details {
			if detail == v.Result.Summary {
				continue
			}
			nodes = append(nodes, core.Text{Content: detail, Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: 18, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Muted)})
			for _, window := range v.Result.values.windows {
				_, windowDetail := usageProbeWindowFormat(window)
				if percent, known := quotaWindowPercent(window); known && detail == windowDetail {
					nodes = append(nodes, ui.Progress{Value: func() float32 { return float32(percent) }, Label: usageProbeWindowName(window)})
				}
			}
		}
		if !v.Updated.IsZero() {
			nodes = append(nodes, ui.Text(apptext.T("更新于 %s", v.Updated.Format("15:04:05")), viewkit.PanelMicroSize, ui.Regular, colors.Faint))
		}
		nodes = append(nodes, ui.Button{Text: apptext.T("配置用量查询"), Size: ui.SizeSmall, Variant: ui.ButtonGhost, TestID: "provider-quota-config-" + p.ID, OnPress: func() {
			a.providerManagerState().page.Set("providers")
			a.openProviderWorkspace(p.ID, "usage")
		}})
		return core.View{TestID: "provider-quota-" + p.ID, Style: core.Style{FlexBasis: core.Pt(280), FlexGrow: 1, MaxWidth: core.Pt(440), MinWidth: core.Pt(0), Padding: core.All(viewkit.PanelInset), Gap: 8, BorderWidth: 1, CornerRadius: 10}, StyleFunc: func() core.Style { return core.Style{Background: colors.Surface(), BorderColor: colors.Line()} }, Children: nodes}
	})
}
