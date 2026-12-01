//go:build !js && !android && !ios

package workbench

import (
	"context"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

const diagLogPageSize = 50

type diagBrowser struct {
	a        *app
	cx       *core.Scope
	ctx      context.Context
	category *core.Signal[string]
	level    *core.Signal[string]
	period   *core.Signal[string]
	text     *core.Signal[string]
	page     *core.Signal[int]
	filters  *core.Signal[bool]
	manage   *core.Signal[bool]
	busy     *core.Signal[bool]
	err      *core.Signal[string]
	notice   *core.Signal[string]
	result   *core.Signal[*diagResult]
	applied  diagFilter
	limit    int
	seq      int
}

func (a *app) newDiagBrowser(cx *core.Scope) *diagBrowser {
	b := &diagBrowser{a: a, cx: cx, ctx: cx.Context(), category: core.NewSignal(cx, ""), level: core.NewSignal(cx, ""),
		period: core.NewSignal(cx, ""), text: core.NewSignal(cx, ""), busy: core.NewSignal(cx, false),
		page: core.NewSignal(cx, 1), filters: core.NewSignal(cx, false), manage: core.NewSignal(cx, false),
		err: core.NewSignal(cx, ""), notice: core.NewSignal(cx, ""), result: core.NewSignal(cx, &diagResult{}), limit: 100}
	b.load(true)
	return b
}

func (b *diagBrowser) pageEvents() ([]diagEvent, int, int) {
	r := b.result.Get()
	pages := max(1, (min(r.Total, 1000)+diagLogPageSize-1)/diagLogPageSize)
	page := min(max(1, b.page.Get()), pages)
	start := min((page-1)*diagLogPageSize, len(r.Events))
	return r.Events[start:min(start+diagLogPageSize, len(r.Events))], page, pages
}

func (b *diagBrowser) changePage(page int) {
	b.a.scrollStashFor("settingsDiagnostics:logs").Reset()
	b.page.Set(page)
	if page*diagLogPageSize > len(b.result.GetUntracked().Events) && b.limit < 1000 {
		b.limit = min(1000, max(b.limit, page*diagLogPageSize))
		b.load(false)
	}
}

func (b *diagBrowser) filter() diagFilter {
	f := diagFilter{Category: b.category.GetUntracked(), Level: b.level.GetUntracked(), Text: b.text.GetUntracked()}
	duration := map[string]time.Duration{"hour": time.Hour, "day": 24 * time.Hour, "week": 7 * 24 * time.Hour}[b.period.GetUntracked()]
	if duration > 0 {
		f.Since = time.Now().Add(-duration)
	}
	return f
}

func (b *diagBrowser) load(reset bool) {
	if reset {
		b.a.scrollStashFor("settingsDiagnostics:logs").Reset()
		b.limit = 100
		b.page.Set(1)
		b.applied = b.filter()
	}
	b.busy.Set(true)
	b.err.Set("")
	b.seq++
	seq, filter, limit, ctx := b.seq, b.applied, b.limit, b.ctx
	go func() {
		var result diagResult
		var err error
		if b.a.diagJournal == nil {
			err = errDiagClosed
		} else {
			result, err = b.a.diagJournal.query(filter, limit)
		}
		if ctx.Err() != nil {
			return
		}
		b.cx.Post(func() {
			if seq != b.seq {
				return
			}
			b.busy.Set(false)
			b.result.Set(&result)
			if err != nil {
				b.err.Set(apptext.T("读取日志失败：%s", redactDiagText(err.Error())))
			}
		})
	}()
}

func (b *diagBrowser) clear(all bool) {
	if b.busy.GetUntracked() || (!all && !b.hasAppliedFilter()) {
		return
	}
	filter := b.applied
	title := apptext.T("清理筛选结果")
	detail := b.cleanupSummary() + "\n" + apptext.T("匹配日志：%d 条", b.result.GetUntracked().Total) + "\n\n" + apptext.T("将永久删除当前筛选条件匹配的历史日志，其他日志保留。此操作无法撤销。")
	if all {
		filter = diagFilter{}
		title, detail = apptext.T("清空全部日志"), apptext.T("将永久删除所有分类的历史日志。此操作无法撤销；确认期间及之后产生的新日志保留。")
	}
	// Capture the cutoff before showing the dialog. Records produced while
	// the user considers the confirmation must never be removed by it.
	filter.Until = time.Now()
	b.a.askConfirm(title, detail, apptext.T("清理"), func() {
		b.busy.Set(true)
		b.err.Set("")
		b.notice.Set("")
		ctx := b.ctx
		go func() {
			n, err := b.a.clearDiagHistory(filter)
			if ctx.Err() != nil {
				return
			}
			b.cx.Post(func() {
				if err != nil {
					b.busy.Set(false)
					b.err.Set(apptext.T("清理日志失败：%s", redactDiagText(err.Error())))
					return
				}
				b.notice.Set(apptext.T("已清理 %d 条日志。", n))
				b.a.logEvent("info", "app", "", "清理日志 · %d 条", n)
				b.load(false)
			})
		}()
	})
}

func (a *app) clearDiagHistory(filter diagFilter) (int, error) {
	if a.diagJournal == nil {
		return 0, errDiagClosed
	}
	n, err := a.diagJournal.clear(filter)
	if err == nil {
		a.diagMu.Lock()
		kept := a.diagEvents[:0]
		for _, ev := range a.diagEvents {
			if !filter.matches(ev) {
				kept = append(kept, ev)
			}
		}
		a.diagEvents = kept
		a.diagMu.Unlock()
	}
	return n, err
}

func (b *diagBrowser) view(cx *core.Scope) core.Node {
	return core.View{Style: ui.FillRest, Children: []core.Node{
		core.Show{When: b.manage.Get, Then: b.managementView},
		core.Show{When: func() bool { return !b.manage.Get() }, Then: b.logView},
	}}
}

func (b *diagBrowser) logView(cx *core.Scope) core.Node {
	colors := ui.ColorsOf(cx)
	severity := []ui.Option[string]{{Value: "", Label: apptext.T("全部日志"), TestID: "diag-log-severity-all", Disabled: b.busy.Get}}
	for _, level := range []string{"error", "exception", "warn", "info"} {
		severity = append(severity, ui.Option[string]{Value: level, Label: diagLevelLabel(level), TestID: "diag-log-severity-" + level, Disabled: b.busy.Get})
	}
	selectField := func(label, id string, value *core.Signal[string], opts []ui.Option[string]) core.Node {
		return ui.Select[string]{Label: apptext.T(label), TestID: id, Value: value.Get, Options: opts,
			Disabled: b.busy.Get, OnChange: func(v string) { value.Set(v); b.notice.Set(""); b.load(true) },
			Style: core.Style{MinWidth: core.Pt(118), FlexGrow: 1, FlexShrink: 1}}
	}
	return core.View{TestID: "diag-log-browser", Style: ui.FillRest.Merge(core.Style{Gap: 8}), Children: []core.Node{
		core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, JustifyContent: core.JustifySpaceBetween, Gap: 8}, Children: []core.Node{
			ui.Tabs[string]{Variant: ui.TabsSegmented, Size: ui.SizeSmall, Label: apptext.T("日志级别"), TestID: "diag-log-severity",
				Options: severity, Value: b.level.Get, OnChange: func(v string) { b.level.Set(v); b.notice.Set(""); b.load(true) }},
			ui.Button{Text: apptext.T("日志管理"), TestID: "diag-log-manage", Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
				OnPress: func() { b.manage.Set(true) }},
		}},
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
			ui.Input{Label: apptext.T("日志查询"), Placeholder: apptext.T("搜索日志、操作或会话关联码"), TestID: "diag-log-query",
				Value: b.text.Get, OnChange: b.text.Set, OnSubmit: func(string) {
					if !b.busy.GetUntracked() {
						b.load(true)
					}
				}, Disabled: b.busy.Get,
				Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), MaxWidth: core.Pt(360)}},
			ui.Button{Text: apptext.T("查询"), TestID: "diag-log-search", Variant: ui.ButtonSecondary, Size: ui.SizeSmall, Disabled: b.busy.Get, OnPress: func() { b.load(true) }},
			ui.Button{TextFunc: func() string {
				count := 0
				for _, value := range []string{b.category.Get(), b.period.Get()} {
					if value != "" {
						count++
					}
				}
				if count > 0 {
					return apptext.T("筛选 (%d)", count)
				}
				return apptext.T("筛选")
			}, TestID: "diag-log-filters", Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				OnPress: func() { b.filters.Update(func(v bool) bool { return !v }) }},
			ui.Button{Text: apptext.T("刷新"), TestID: "diag-log-refresh", Variant: ui.ButtonGhost, Size: ui.SizeSmall, Disabled: b.busy.Get, OnPress: func() { b.load(true) }},
		}},
		core.Show{When: b.filters.Get, Then: func(cx *core.Scope) core.Node {
			return core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6}, Children: []core.Node{
				selectField("日志分类", "diag-log-category", b.category, []ui.Option[string]{
					{Value: "", Label: apptext.T("全部分类")}, {Value: "app", Label: diagCategoryLabel("app")},
					{Value: "startup", Label: diagCategoryLabel("startup")}, {Value: "acp", Label: "ACP"}, {Value: "git", Label: "Git"},
					{Value: "session", Label: diagCategoryLabel("session")}, {Value: "notification", Label: diagCategoryLabel("notification")}}),
				selectField("时间范围", "diag-log-period", b.period, []ui.Option[string]{
					{Value: "", Label: apptext.T("全部时间")}, {Value: "hour", Label: apptext.T("最近一小时")},
					{Value: "day", Label: apptext.T("最近一天")}, {Value: "week", Label: apptext.T("最近七天")}}),
				ui.Button{Text: apptext.T("重置筛选"), TestID: "diag-log-reset", Variant: ui.ButtonGhost, Size: ui.SizeSmall, Disabled: b.busy.Get,
					OnPress: func() { b.category.Set(""); b.level.Set(""); b.period.Set(""); b.text.Set(""); b.load(true) }},
			}}
		}},
		core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6, AlignItems: core.AlignCenter}, Children: []core.Node{
			core.Show{When: b.busy.Get, Then: func(*core.Scope) core.Node {
				return viewkit.ActivityIndicator(viewkit.PanelMicroSize, func() string { return apptext.T("正在读取日志…") }, "diag-log-read-progress", b.a.reduceEffects.Get)
			}},
			core.Text{TestID: "diag-log-status", ContentFunc: func() string {
				if b.busy.Get() {
					return apptext.T("正在读取日志…")
				}
				r := b.result.Get()
				events, _, _ := b.pageEvents()
				return apptext.T("共 %d 条匹配，已显示 %d 条", r.Total, len(events))
			}, Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
			core.Text{ContentFunc: func() string {
				var active []string
				if v := b.category.Get(); v != "" {
					active = append(active, diagCategoryLabel(v))
				}
				if v := b.period.Get(); v != "" {
					active = append(active, map[string]string{"hour": apptext.T("最近一小时"), "day": apptext.T("最近一天"), "week": apptext.T("最近七天")}[v])
				}
				return strings.Join(active, " · ")
			}, Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
		}},
		core.Show{When: func() bool { return b.err.Get() != "" }, Then: func(cx *core.Scope) core.Node {
			return core.Text{TestID: "diag-log-error", ContentFunc: b.err.Get, Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Danger)}
		}},
		core.Show{When: func() bool { return b.notice.Get() != "" }, Then: func(cx *core.Scope) core.Node {
			return core.Text{ContentFunc: b.notice.Get, Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)}
		}},
		core.Show{When: func() bool { return b.result.Get().Ignored > 0 }, Then: func(cx *core.Scope) core.Node {
			return core.Text{ContentFunc: func() string {
				return apptext.T("已跳过 %d 条无法识别的记录，原文件保留。", b.result.Get().Ignored)
			},
				Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Warn)}
		}},
		b.a.scrollStashFor("settingsDiagnostics:logs").Bind(cx, core.Scroll{TestID: "settings-page", Style: ui.FillRest, Children: []core.Node{
			core.List{TestID: "diag-log-list", Viewport: core.ListViewportParent, EstimatedSize: 56, Gap: 0,
				Count: func() int { events, _, _ := b.pageEvents(); return len(events) }, Key: func(i int) any { events, _, _ := b.pageEvents(); return events[i].ID },
				Style: core.Style{Padding: core.Edges{Right: scrollbarGutter}},
				Empty: ui.Text(apptext.T("没有匹配的日志；可调整筛选条件或刷新。"), 11, ui.Regular, colors.Faint),
				Row: func(cx *core.Scope, row core.ListRow) core.Node {
					return core.Dynamic(func(cx *core.Scope) core.Node {
						events, _, _ := b.pageEvents()
						i := row.Index()
						if i < 0 || i >= len(events) {
							return nil
						}
						return b.a.diagLogRow(cx, events[i])
					})
				}},
		}}),
		core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, JustifyContent: core.JustifySpaceBetween, Gap: 6}, Children: []core.Node{
			core.Text{ContentFunc: func() string {
				_, page, pages := b.pageEvents()
				return apptext.T("第 %d / %d 页 · 每页 %d 条", page, pages, diagLogPageSize)
			},
				Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
			ui.Pagination{Page: func() int { _, page, _ := b.pageEvents(); return page }, TotalPages: func() int { _, _, pages := b.pageEvents(); return pages },
				VisiblePages: 3, Disabled: b.busy.Get, Label: apptext.T("日志分页"), PreviousLabel: apptext.T("上一页"), NextLabel: apptext.T("下一页"),
				TestID: "diag-log-pages", OnChange: b.changePage},
		}},
		core.Show{When: func() bool { return b.result.Get().Total > 1000 }, Then: func(cx *core.Scope) core.Node {
			return ui.Text(apptext.T("最多显示 1000 条，请缩小筛选范围。"), 11, ui.Regular, colors.Faint)
		}},
	}}
}
