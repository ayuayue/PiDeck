//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// Short records take one line. Operational context is visible below the
// action, and every record can reveal its full text and correlation data.
func (a *app) diagLogRow(cx *core.Scope, ev diagEvent) core.Node {
	colors := ui.ColorsOf(cx)
	variant, weight := ui.BadgeNeutral, ui.Regular
	problem := ev.Level == "error" || ev.Level == "exception"
	if problem {
		variant, weight = ui.BadgeDanger, ui.Semibold
	} else if ev.Level == "warn" {
		variant = ui.BadgeWarn
	}
	meta := fmt.Sprintf("%s · %s · %s", ev.Time.Local().Format("2006-01-02 15:04:05"), diagLevelLabel(ev.Level), diagCategoryLabel(ev.Category))
	if ev.Session != "" {
		meta += " · #" + ev.Session
	}
	record := meta + "\n" + ev.Text
	title, preview, _ := strings.Cut(ev.Text, " · ")
	expanded := core.NewSignal(cx, false)
	return core.View{TestID: "diag-log-" + ev.ID, StyleFunc: func() core.Style {
		st := core.Style{Gap: 2, Padding: core.Symmetric(4, 6), Borders: core.Edges{Bottom: 1}, BorderColors: core.EdgeColors{Bottom: colors.Now().Line}}
		if problem {
			st.Background = ui.Mix(colors.Background(), colors.Danger(), 0.045)
		}
		return st
	}, Children: []core.Node{
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
			core.Text{Content: ev.Time.Local().Format("01-02 15:04:05"), Style: core.Style{FontSize: 10.5, FlexShrink: 0}, StyleFunc: ui.Colored(colors.Muted)},
			ui.Badge{Text: diagLevelLabel(ev.Level), Variant: variant},
			core.Text{Content: diagCategoryLabel(ev.Category), Style: core.Style{FontSize: 10.5, FlexShrink: 0}, StyleFunc: ui.Colored(colors.Muted)},
			core.Text{Content: title, MaxLines: 2, EllipsizeMode: core.EllipsizeTail,
				Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 12, LineHeight: 17, FontWeight: weight}, StyleFunc: ui.Colored(colors.Text)},
			ui.Button{TextFunc: func() string {
				if expanded.Get() {
					return apptext.T("收起")
				}
				return apptext.T("详情")
			}, Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "diag-log-expand-" + ev.ID,
				OnPress: func() { expanded.Update(func(v bool) bool { return !v }) }},
			ui.Button{Text: apptext.T("复制"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "diag-log-copy-" + ev.ID,
				OnPress: func() { a.cx.SetClipboard(record); a.toast(ui.ToastSuccess, "已复制", "") }},
		}},
		core.Show{When: func() bool { return preview != "" && !expanded.Get() }, Then: func(cx *core.Scope) core.Node {
			return core.Text{TestID: "diag-log-preview-" + ev.ID, Content: preview, MaxLines: 2, EllipsizeMode: core.EllipsizeTail,
				Style: core.Style{FontSize: 11.5, LineHeight: 16, FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Text)}
		}},
		core.Show{When: expanded.Get, Then: func(cx *core.Scope) core.Node {
			return core.View{TestID: "diag-log-details-" + ev.ID, Style: core.Style{Gap: 4, Padding: core.Edges{Top: 4, Bottom: 4}}, Children: []core.Node{
				core.Text{Content: record, Selectable: core.SelectableOn, Style: core.Style{FontSize: 11.5, LineHeight: 17}, StyleFunc: ui.Colored(colors.Text)},
				ui.Text(apptext.T("记录 ID：%s", ev.ID), 10.5, ui.Regular, colors.Muted),
				core.Show{When: func() bool {
					switch ev.Text {
					case "打开会话", "创建会话", "删除会话", "回合开始", "回合结束":
						return true
					}
					return false
				}, Then: func(cx *core.Scope) core.Node {
					return ui.Text(apptext.T("此历史记录只保存了动作，未包含更多运行细节。"), 11, ui.Regular, colors.Muted)
				}},
			}}
		}},
	}}
}

func diagCategoryLabel(category string) string {
	switch category {
	case "startup":
		return apptext.T("启动")
	case "acp":
		return "ACP"
	case "git":
		return "Git"
	case "session":
		return apptext.T("会话")
	case "notification":
		return apptext.T("通知")
	default:
		return apptext.T("应用")
	}
}

func diagLevelLabel(level string) string {
	switch level {
	case "warn":
		return apptext.T("提醒")
	case "error":
		return apptext.T("错误")
	case "exception":
		return apptext.T("异常")
	default:
		return apptext.T("普通")
	}
}
