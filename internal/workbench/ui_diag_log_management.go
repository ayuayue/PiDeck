//go:build !js && !android && !ios

package workbench

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

func (b *diagBrowser) hasAppliedFilter() bool {
	f := b.applied
	return f.Category != "" || f.Level != "" || strings.TrimSpace(f.Text) != "" || !f.Since.IsZero()
}

// Cleanup describes the submitted query, never an unsubmitted search draft.
func (b *diagBrowser) cleanupSummary() string {
	f := b.applied
	category, level, period := apptext.T("全部分类"), apptext.T("全部级别"), apptext.T("全部时间")
	if f.Category != "" {
		category = diagCategoryLabel(f.Category)
	}
	if f.Level != "" {
		level = diagLevelLabel(f.Level)
	}
	if !f.Since.IsZero() {
		period = apptext.T("起始时间：%s", f.Since.Local().Format("2006-01-02 15:04:05"))
	}
	summary := strings.Join([]string{category, level, period}, " · ")
	if text := strings.TrimSpace(f.Text); text != "" {
		summary += "\n" + apptext.T("关键词：%s", text)
	}
	return summary
}

func (b *diagBrowser) openDirectory() {
	b.err.Set("")
	b.notice.Set(apptext.T("已请求在文件管理器中打开日志目录。"))
	b.cx.OpenURL(fileURL(b.a.diagDir()), func(opened bool) {
		b.cx.Post(func() {
			if b.ctx.Err() != nil {
				return
			}
			if !opened {
				b.notice.Set("")
				b.err.Set(apptext.T("无法打开日志目录，可复制下方路径手动打开。"))
			}
		})
	})
}

func (b *diagBrowser) managementView(cx *core.Scope) core.Node {
	colors := ui.ColorsOf(cx)
	actionRow := func(title string, description func() string, control core.Node) core.Node {
		return core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 12, Padding: core.Symmetric(14, 2)}, Children: []core.Node{
			core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, FlexBasis: core.Pt(260), MinWidth: core.Pt(0), Gap: 5}, Children: []core.Node{
				ui.Text(title, 12.5, ui.Semibold, colors.Text),
				core.Text{ContentFunc: description, Style: core.Style{FontSize: 11.5, LineHeight: 17}, StyleFunc: ui.Colored(colors.Muted)},
			}},
			control,
		}}
	}
	return core.View{TestID: "diag-log-management", Style: ui.FillRest.Merge(core.Style{Gap: 10}), Children: []core.Node{
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, JustifyContent: core.JustifySpaceBetween, Gap: 8}, Children: []core.Node{
			core.Text{Content: apptext.T("日志管理"), Role: core.RoleHeader, Style: core.Style{FontSize: 14, FontWeight: ui.Semibold}, StyleFunc: ui.Colored(colors.Text)},
			ui.Button{Text: apptext.T("返回日志"), TestID: "diag-log-back", Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
				OnPress: func() { b.manage.Set(false) }},
		}},
		ui.Text(apptext.T("日志保存在本机，自动轮转。启动参数已脱敏，不记录对话正文；会话使用匿名关联码。"), 11, ui.Regular, colors.Muted),
		core.View{TestID: "diag-log-management-feedback", Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, MinHeight: core.Pt(34)}, Children: []core.Node{
			core.Show{When: b.busy.Get, Then: func(*core.Scope) core.Node {
				return viewkit.ActivityIndicator(viewkit.PanelMicroSize, func() string { return apptext.T("正在处理日志…") }, "diag-log-manage-progress", b.a.reduceEffects.Get)
			}},
			core.Text{ContentFunc: func() string {
				if b.busy.Get() {
					return apptext.T("正在处理日志…")
				}
				if message := b.err.Get(); message != "" {
					return message
				}
				if message := b.notice.Get(); message != "" {
					return message
				}
				return apptext.T("选择下方操作，清理前会再次确认。")
			}, StyleFunc: func() core.Style {
				tone := colors.Muted()
				if b.err.Get() != "" {
					tone = colors.Danger()
				} else if b.notice.Get() != "" {
					tone = colors.Up()
				}
				return core.Style{FontSize: 12, LineHeight: 18, Color: tone, MinWidth: core.Pt(0), FlexShrink: 1}
			}},
		}},
		core.Scroll{TestID: "diag-log-management-actions", Style: ui.FillRest, Children: []core.Node{
			core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset}}, Children: []core.Node{
				actionRow(apptext.T("日志目录"), b.a.diagDir,
					core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 4}, Children: []core.Node{
						ui.Button{Text: apptext.T("复制路径"), TestID: "diag-log-copy-directory", Variant: ui.ButtonGhost, Size: ui.SizeSmall,
							OnPress: func() {
								b.cx.SetClipboard(b.a.diagDir())
								b.err.Set("")
								b.notice.Set(apptext.T("日志目录路径已复制。"))
							}},
						ui.Button{Text: apptext.T("打开日志目录"), TestID: "diag-log-open-directory", Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
							Disabled: b.busy.Get, OnPress: b.openDirectory},
					}}),
				setDivider(),
				actionRow(apptext.T("清理筛选结果"), func() string {
					if !b.hasAppliedFilter() {
						return apptext.T("请先返回日志设置筛选条件；清空所有历史日志请使用下方操作。")
					}
					return b.cleanupSummary() + "\n" + apptext.T("匹配日志：%d 条", b.result.Get().Total) + "\n" + apptext.T("只删除上述范围内的历史日志，其他日志保留。")
				}, ui.Button{Text: apptext.T("清理筛选结果"), TestID: "diag-log-clear-filtered", Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
					Disabled: func() bool { return b.busy.Get() || !b.hasAppliedFilter() || b.result.Get().Total == 0 }, OnPress: func() { b.clear(false) }}),
				setDivider(),
				actionRow(apptext.T("清空全部日志"), func() string {
					return apptext.T("将永久删除所有分类的历史日志。此操作无法撤销；确认期间及之后产生的新日志保留。")
				}, ui.Button{Text: apptext.T("清空全部日志"), TestID: "diag-log-clear-all", Variant: ui.ButtonDanger, Size: ui.SizeSmall,
					Disabled: b.busy.Get, OnPress: func() { b.clear(true) }}),
			}}}},
	}}
}
