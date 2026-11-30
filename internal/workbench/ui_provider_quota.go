//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) providerQuotaNode(s *session) core.Node {
	// A provider ID on a remote host need not belong to the local account.
	if s.Target.remote() {
		return nil
	}
	return core.Func(func(cx *core.Scope) core.Node {
		cx.Effect(func() {
			id, open := s.model.Get().Provider, s.usageOpen.Get()
			if id == "" || !open {
				return
			}
			q := a.quotaFor(id)
			v := q.view.Get()
			if a.clock != nil {
				a.clock.Get()
			}
			if quotaDue(v, a.cx.Now()) {
				cx.Untrack(func() { a.refreshProviderQuota(id, false) })
			}
		})
		return core.Dynamic(func(cx *core.Scope) core.Node {
			id := s.model.Get().Provider
			if id == "" {
				return nil
			}
			q := a.quotaFor(id)
			v := q.view.Get()
			colors := ui.ColorsOf(cx)
			text := func(value, testID string) core.Node {
				return core.Text{Content: value, TestID: testID, Style: core.Style{FontSize: 11, LineHeight: 17, MinWidth: core.Pt(0), FlexShrink: 1},
					StyleFunc: ui.Colored(colors.Muted)}
			}
			children := []core.Node{
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
					core.Text{Content: apptext.T("账户额度 · %s", id), TestID: "usage-account-provider", MaxLines: 1,
						Style: core.Style{FontSize: 12, FontWeight: ui.Semibold, FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)},
					ui.Button{Text: apptext.T("刷新"), TestID: "usage-account-refresh", Size: ui.SizeSmall, Variant: ui.ButtonGhost,
						Disabled: func() bool { return q.view.Get().Busy }, OnPress: func() { a.refreshProviderQuota(id, true) }},
				}},
			}
			if status := quotaStatus(v); status != "" {
				children = append(children, core.Text{Content: status, TestID: "usage-account-status", Style: core.Style{FontSize: 11, LineHeight: 17},
					StyleFunc: func() core.Style {
						if v.Problem != "" {
							return core.Style{Color: colors.Danger()}
						}
						return core.Style{Color: colors.Muted()}
					}})
			}
			if v.Enabled && v.Result.Summary != "" {
				if v.Problem != "" {
					children = append(children, text(apptext.T("显示上次成功结果（已过期）"), "usage-account-stale"))
				}
				for _, detail := range v.Result.Details {
					children = append(children, text(detail, ""))
					// Details keep the API's units, remaining quota and reset time.
					// A window's bar follows its own detail rather than the headline.
					for _, w := range v.Result.values.windows {
						_, windowDetail := usageProbeWindowFormat(w)
						if percent, known := quotaWindowPercent(w); known && detail == windowDetail {
							children = append(children, ui.Progress{Value: func() float32 { return float32(percent) },
								TestID: "usage-account-window-" + w.key, Label: usageProbeWindowName(w)})
						}
					}
				}
			}
			if !v.Updated.IsZero() {
				children = append(children, text(apptext.T("更新于 %s", v.Updated.Format("15:04:05")), "usage-account-updated"))
			} else if !v.Checked.IsZero() {
				children = append(children, text(apptext.T("上次检查：%s", v.Checked.Format("15:04:05")), "usage-account-updated"))
			}
			children = append(children, ui.Button{Text: apptext.T("配置用量查询"), TestID: "usage-account-config", Size: ui.SizeSmall,
				Variant: ui.ButtonSecondary, OnPress: func() { s.usageOpen.Set(false); a.openProviderSection(id, "usage", nil) }})
			return core.View{TestID: "usage-account", Style: core.Style{Gap: 6, Padding: core.Edges{Top: 10}, Borders: core.Edges{Top: 1}, MinWidth: core.Pt(0)},
				StyleFunc: func() core.Style { return core.Style{BorderColors: core.EdgeColors{Top: colors.Line()}} }, Children: children}
		})
	})
}
