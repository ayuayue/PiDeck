//go:build !js && !android && !ios

package workbench

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func taskMatchesState(t *scheduledTask, state string) bool {
	switch state {
	case "enabled":
		return t.Enabled
	case "disabled":
		return !t.Enabled
	case "failed":
		return t.LastStatus == taskFailed || t.LastStatus == taskTimeout || t.LastStatus == taskInterrupted
	}
	return true
}

// tasksPane separates the schedule catalog from readable execution results.
func (a *app) tasksPane() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		presets := a.acpPresetChoices(cx, func() bool { return true })
		query, state, wide := core.NewSignal(cx, ""), core.NewSignal(cx, ""), core.NewSignal(cx, true)
		count := func(filter string) func() int {
			return func() int {
				a.taskRev.Get()
				n := 0
				for _, t := range a.taskList() {
					if taskMatchesState(t, filter) {
						n++
					}
				}
				return n
			}
		}
		var filters []core.Node
		for _, f := range []struct{ id, label string }{{"", "全部"}, {"enabled", "已启用"}, {"disabled", "已停用"}, {"failed", "失败"}} {
			filters = append(filters, a.managementFilter(cx, "task-filter-"+f.id, f.label, count(f.id),
				func() bool { return state.Get() == f.id }, func() { state.Set(f.id) }))
		}
		list := core.Dynamic(func(cx *core.Scope) core.Node {
			a.taskRev.Get()
			a.langRev.Get()
			if a.env != nil {
				a.env.Get()
			}
			all := a.taskList()
			var shown []*scheduledTask
			for _, t := range all {
				if taskMatchesState(t, state.Get()) && resourceMatches(query.Get(), t.Name, t.Prompt, t.Project, t.Cron, t.Backend) {
					shown = append(shown, t)
				}
			}
			if len(shown) == 0 {
				text := apptext.T("没有匹配的定时任务。")
				if len(all) == 0 {
					text = apptext.T("还没有定时任务。按 cron 建一个，应用在后台按时开会话并发送提示词。")
				}
				return resourceEmpty(cx, apptext.T("定时任务"), text)
			}
			return core.List{TestID: "task-list", Count: func() int { return len(shown) }, Key: func(i int) any { return shown[i].ID },
				Style: ui.FillRest, Gap: 10, EstimatedSize: 150,
				Row: func(cx *core.Scope, row core.ListRow) core.Node {
					return core.Each(func() []*scheduledTask {
						i := row.Index()
						if i >= len(shown) {
							return nil
						}
						return shown[i : i+1]
					}, func(t *scheduledTask) string { return t.ID }, func(cx *core.Scope, get func() *scheduledTask, _ func() int) core.Node {
						return core.View{Style: core.Style{Padding: core.Edges{Left: 12, Right: viewkit.PanelInset}}, Children: []core.Node{
							a.taskManagementCard(cx, get(), presets),
						}}
					})
				}}
		})
		return core.View{Style: ui.FillRest.Merge(core.Style{FlexBasis: core.Pct(0)}), Children: []core.Node{
			a.managementHeader(cx, "定时任务", "按 cron 在后台开始一个新会话并发送提示词；pi 与 ACP 都能跑，运行记录留在本机。", lucide.CalendarClock,
				ui.Button{TextFunc: func() string { a.langRev.Get(); return apptext.T("新建任务") }, Icon: lucide.Plus, TestID: "task-new", OnPress: a.openTaskForm}),
			core.View{OnLayout: func(b core.Bounds) { wide.Set(b.Size.Width >= 760) },
				Style: ui.FillRest.Merge(core.Style{FlexBasis: core.Pct(0), Gap: 12, Padding: core.All(viewkit.PanelInset)}), Children: []core.Node{
					core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 12}, Children: []core.Node{
						core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 4}, Children: filters},
						core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(180)}, Children: []core.Node{
							a.managementSearch(cx, "task-search", "搜索任务…", query.Get, query.Set),
						}},
					}},
					core.View{TestID: "task-management-layout", Style: ui.FillRest.Merge(core.Style{FlexBasis: core.Pct(0), Gap: viewkit.PanelGap}),
						StyleFunc: func() core.Style {
							if wide.Get() {
								return core.Style{Direction: core.Row}
							}
							return core.Style{Direction: core.Column}
						}, Children: []core.Node{
							managementPanel(cx, "task-catalog", ui.FillRest.Merge(core.Style{Padding: core.Edges{Top: 12, Bottom: 12}}), list),
							core.View{StyleFunc: func() core.Style {
								st := core.Style{MinWidth: core.Pt(0), MinHeight: core.Pt(0), FlexShrink: 1}
								if wide.Get() {
									st.Width = core.Pct(38)
								} else {
									st.Height, st.MinHeight, st.FlexShrink = core.Pct(45), core.Pt(140), 0
								}
								return st
							}, Children: []core.Node{managementPanel(cx, "task-history-panel", ui.FillRest, a.taskManagementHistory())}},
						}},
				}},
		}}
	})
}

func (a *app) taskManagementCard(cx *core.Scope, t *scheduledTask, presets *core.Resource[[]acpPreset]) core.Node {
	colors := ui.ColorsOf(cx)
	status, ink := apptext.T("尚未运行"), colors.Muted
	if t.LastStatus != "" {
		status = taskStatusLabel(t.LastStatus)
		ink = func() core.Color { return taskStatusColor(colors, t.LastStatus) }
	}
	return core.View{TestID: "task-row-" + t.ID, StyleFunc: func() core.Style {
		return core.Style{Padding: core.All(12), MinWidth: core.Pt(0), Gap: 10, CornerRadius: 7, BorderWidth: 1, BorderColor: colors.Line()}
	}, Children: []core.Node{
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, MinWidth: core.Pt(0)}, Children: []core.Node{
			ui.Icon(lucide.CalendarClock, viewkit.PanelIconSize, colors.Accent),
			ui.Press{TestID: "task-select-" + t.ID, Label: t.Name, OnPress: func() { a.editTask(t.ID) },
				Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0)},
				Children: []core.Node{core.Text{Content: t.Name, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FontSize: viewkit.PanelTextSize, FontWeight: ui.Semibold}, StyleFunc: ui.Colored(colors.Text)}}},
			ui.Switch{Checked: func() bool { return t.Enabled }, Label: apptext.T("启用定时任务"), TestID: "task-enabled-" + t.ID,
				OnChange: func(on bool) { a.toggleTask(t.ID, on) }},
		}},
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, Wrap: core.Wrap}, Children: []core.Node{
			core.Dynamic(func(cx *core.Scope) core.Node {
				return managementTag(cx, taskBackendLabel(t, acpPresetChoice(presets, t.ACPPreset)), colors.Accent)
			}),
			core.Text{Content: t.Cron, Style: core.Style{FontFamily: viewkit.MonoFont(), FontSize: viewkit.PanelCaptionSize}, StyleFunc: ui.Colored(colors.Text)},
			managementTag(cx, status, ink),
		}},
		core.Text{Content: a.taskProjectLabel(t), MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
			Style: core.Style{FontSize: viewkit.PanelCaptionSize, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(colors.Muted)},
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, Wrap: core.Wrap, MinWidth: core.Pt(0)}, Children: []core.Node{
			core.Text{Content: a.taskScheduleText(t), MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
				Style: core.Style{FontSize: viewkit.PanelCaptionSize, FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(100)}, StyleFunc: ui.Colored(colors.Muted)},
			ui.Button{Text: apptext.T("运行"), Icon: lucide.Play, Variant: ui.ButtonTinted, Size: ui.SizeSmall, TestID: "task-run-" + t.ID,
				Disabled: func() bool { return t.LastStatus == taskRunning }, OnPress: func() { a.runTaskNow(t.ID) }},
			ui.IconButton{Icon: lucide.SquarePen, Label: apptext.T("编辑"), Tint: colors.Accent, TestID: "task-edit-" + t.ID,
				Size: viewkit.PanelControlSize, IconSize: viewkit.PanelDetailIconSize, OnPress: func() { a.editTask(t.ID) }},
			ui.IconButton{Icon: lucide.Trash, Label: apptext.T("删除"), Tint: colors.Danger, TestID: "task-delete-" + t.ID,
				Size: viewkit.PanelControlSize, IconSize: viewkit.PanelDetailIconSize, OnPress: func() {
					a.askConfirm("删除定时任务", "「"+t.Name+"」不再按时间运行；运行历史会一起删除。", "删除", func() { a.removeTask(t.ID) })
				}},
		}},
	}}
}

func (a *app) taskManagementHistory() core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		a.taskRev.Get()
		a.langRev.Get()
		runs := a.taskRunList()
		var rows []core.Node
		for _, run := range runs {
			if len(rows) >= 8 {
				break
			}
			r := run
			ink := func() core.Color { return taskStatusColor(colors, r.Status) }
			children := []core.Node{
				core.Text{Content: r.TaskName, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FontSize: viewkit.PanelTextSize, FontWeight: ui.Medium}, StyleFunc: ui.Colored(colors.Text)},
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 8}, Children: []core.Node{
					managementTag(cx, taskStatusLabel(r.Status), ink),
					ui.Text(r.StartedAt.Format("01-02 15:04"), viewkit.PanelMicroSize, ui.Regular, colors.Muted),
					core.View{Style: core.Style{FlexGrow: 1}},
					core.Show{When: func() bool { return r.Error != "" }, Then: func(*core.Scope) core.Node {
						return ui.IconButton{Icon: lucide.Copy, Label: apptext.T("复制"), TestID: "task-run-copy-" + r.ID, Tint: colors.Accent,
							Size: viewkit.PanelActionSize, IconSize: viewkit.PanelDetailIconSize, OnPress: func() { cx.SetClipboard(r.Error) }}
					}},
					core.Show{When: func() bool { return r.SessionID != "" }, Then: func(*core.Scope) core.Node {
						return ui.IconButton{Icon: lucide.ArrowUpRight, Label: apptext.T("打开会话"), TestID: "task-run-open-" + r.ID, Tint: colors.Accent,
							Size: viewkit.PanelActionSize, IconSize: viewkit.PanelDetailIconSize, OnPress: func() { a.openTaskRunSession(r) }}
					}},
				}},
			}
			if strings.TrimSpace(r.Error) != "" {
				children = append(children, core.View{TestID: "task-run-error-" + r.ID, Selectable: true,
					StyleFunc: func() core.Style {
						return core.Style{Padding: core.All(10), CornerRadius: 6, MinWidth: core.Pt(0), Background: ui.Alpha(colors.Danger(), 0.07)}
					}, Children: []core.Node{core.Text{Content: r.Error,
						Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: viewkit.PanelLineHeight}, StyleFunc: ui.Colored(colors.Text)}}})
			}
			rows = append(rows, core.View{TestID: "task-run-row-" + r.ID, Style: core.Style{Gap: 8, MinWidth: core.Pt(0), Padding: core.Symmetric(12, 0)},
				StyleFunc: func() core.Style { return core.Style{Borders: core.Edges{Bottom: 1}, BorderColor: colors.Line()} }, Children: children})
		}
		if len(rows) == 0 {
			rows = append(rows, resourceEmpty(cx, apptext.T("还没有运行记录。"), ""))
		}
		return core.View{Style: ui.FillRest, Children: []core.Node{
			core.View{StyleFunc: func() core.Style {
				return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Padding: core.All(viewkit.PanelInset),
					Borders: core.Edges{Bottom: 1}, BorderColor: colors.Line(), FlexShrink: 0}
			}, Children: []core.Node{ui.Icon(lucide.Clock, viewkit.PanelIconSize, colors.Accent),
				ui.Text(apptext.T("运行历史"), viewkit.PanelTextSize, ui.Semibold, colors.Text)}},
			core.Scroll{TestID: "task-run-history", Style: ui.FillRest, Children: []core.Node{
				core.View{Style: core.Style{Padding: core.Edges{Left: 12, Right: viewkit.PanelInset}, MinWidth: core.Pt(0)}, Children: rows},
			}},
		}}
	})
}
