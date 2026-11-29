//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// turnRetryCard stays on the failed request while pi waits and reconnects.
// Only its labels read the clock: selection and buttons remain stable.
func (a *app) turnRetryCard(s *session, t func() turn, now func() time.Time) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		active := func() bool { tt := t(); return tt.Retry.Active && tt.End.IsZero() }
		ink := func() core.Color {
			if active() {
				return colors.Warn()
			}
			if t().Status == chat.Cancelled {
				return colors.Muted()
			}
			return colors.Danger()
		}
		title := func() string {
			if active() {
				if t().Retry.Next.After(now()) {
					return apptext.T("等待自动重试")
				}
				return apptext.T("正在自动重试")
			}
			if t().Status == chat.Cancelled {
				return apptext.T("自动重试已停止")
			}
			return apptext.T("自动重试失败")
		}
		meta := func() string {
			tt := t()
			r := tt.Retry
			count := apptext.T("第 %d 次重试", r.Attempt)
			if r.MaxAttempts > 0 {
				count = apptext.T("第 %d / %d 次重试", r.Attempt, r.MaxAttempts)
			}
			parts := []string{count}
			end := r.End
			if !tt.End.IsZero() {
				end = tt.End
			}
			if active() {
				end = now()
				if left := r.Next.Sub(end); left > 0 {
					seconds := int((left + time.Second - 1) / time.Second)
					parts = append(parts, apptext.T("%d 秒后重试", seconds))
				}
			}
			if !r.Started.IsZero() && !end.IsZero() {
				parts = append(parts, apptext.T("已用 %s", duration(max(time.Duration(0), end.Sub(r.Started)))))
			}
			return strings.Join(parts, " · ")
		}
		return core.View{TestID: "turn-retry-card", Style: core.Style{MinWidth: core.Pt(0), Gap: 8,
			Padding: core.Symmetric(12, 14), CornerRadius: ui.RadiusControl, BorderWidth: 1},
			StyleFunc: func() core.Style {
				return core.Style{Background: ui.Alpha(ink(), 0.07), BorderColor: ui.Alpha(ink(), 0.28)}
			}, Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 10}, Children: []core.Node{
					core.Show{When: active, Then: func(*core.Scope) core.Node { return ui.Spinner{Size: 14} }, Else: func(*core.Scope) core.Node {
						return ui.Icon(lucide.CircleAlert, 16, ink)
					}},
					core.Text{ContentFunc: title, Style: core.Style{FontSize: 13, FontWeight: ui.Semibold, FlexGrow: 1,
						FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(ink)},
					core.Show{When: active, Then: func(*core.Scope) core.Node {
						return ui.Button{Text: apptext.T("停止重试"), Icon: lucide.Square, Size: ui.SizeSmall, Variant: ui.ButtonSecondary,
							TestID: "turn-retry-stop", OnPress: func() { a.stop(s) }}
					}, Else: func(*core.Scope) core.Node {
						if retry := a.retryAction(s, t()); retry != nil {
							return ui.Button{Text: apptext.T("重试"), Size: ui.SizeSmall, Variant: ui.ButtonSecondary, OnPress: retry}
						}
						return core.Group{}
					}},
				}},
				core.Text{ContentFunc: meta, Style: core.Style{FontSize: 12, LineHeight: 18}, StyleFunc: ui.Colored(colors.Muted)},
				core.Text{ContentFunc: func() string {
					tt := t()
					if tt.Status != chat.Cancelled && tt.Err != "" {
						return tt.Err
					}
					return tt.Retry.Error
				}, Selectable: core.SelectableOn, Style: core.Style{FontSize: 12.5, LineHeight: 19, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)},
			}}
	})
}
