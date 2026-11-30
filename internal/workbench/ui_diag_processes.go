//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

const diagProcessPageSize = 10

type diagProcessBrowser struct {
	a        *app
	query    *core.Signal[string]
	page     *core.Signal[int]
	selected *core.Signal[map[string]bool]
}

func (a *app) newDiagProcessBrowser(cx *core.Scope) *diagProcessBrowser {
	return &diagProcessBrowser{a: a, query: core.NewSignal(cx, ""), page: core.NewSignal(cx, 1),
		selected: core.NewSignalFunc(cx, map[string]bool{}, nil)}
}

// Include the PID and terminal run so a restarted program behind an unchanged
// session or tab ID is never selected or stopped by an earlier confirmation.
func diagProcessKey(p procInfo) string {
	return fmt.Sprintf("%s:%s:%d:%d", p.Kind, p.ID, p.PID, p.Run)
}

func (b *diagProcessBrowser) rows() []procInfo {
	procs := b.a.diagProcs.Get()
	if procs == nil {
		return nil
	}
	query := strings.ToLower(strings.TrimSpace(b.query.Get()))
	rows := make([]procInfo, 0, len(*procs))
	for _, p := range *procs {
		if query == "" || strings.Contains(strings.ToLower(p.Name+"\n"+p.Detail+"\n"+p.ID), query) {
			rows = append(rows, p)
		}
	}
	return rows
}

func (b *diagProcessBrowser) pageRows() ([]procInfo, int, int) {
	rows := b.rows()
	pages := max(1, (len(rows)+diagProcessPageSize-1)/diagProcessPageSize)
	page := min(max(1, b.page.Get()), pages)
	start := (page - 1) * diagProcessPageSize
	return rows[start:min(start+diagProcessPageSize, len(rows))], page, pages
}

func (b *diagProcessBrowser) picked() []procInfo {
	var picked []procInfo
	selected, procs := b.selected.Get(), b.a.diagProcs.Get()
	if procs != nil {
		for _, p := range *procs {
			if p.CanStop && selected[diagProcessKey(p)] {
				picked = append(picked, p)
			}
		}
	}
	return picked
}

func (b *diagProcessBrowser) selectRows(rows []procInfo, on bool) {
	selected := make(map[string]bool)
	for _, p := range b.picked() {
		selected[diagProcessKey(p)] = true
	}
	for _, p := range rows {
		if !p.CanStop {
			continue
		}
		key := diagProcessKey(p)
		if on {
			selected[key] = true
		} else {
			delete(selected, key)
		}
	}
	b.selected.Set(selected)
}

func (b *diagProcessBrowser) pageSelection() (selected, available int) {
	rows, _, _ := b.pageRows()
	for _, p := range rows {
		if p.CanStop {
			available++
			if b.selected.Get()[diagProcessKey(p)] {
				selected++
			}
		}
	}
	return
}

func (b *diagProcessBrowser) view(cx *core.Scope) core.Node {
	colors := ui.ColorsOf(cx)
	return core.View{TestID: "diag-process-browser", Style: ui.FillRest.Merge(core.Style{Gap: 8}), Children: []core.Node{
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
			ui.Input{Label: apptext.T("搜索进程"), Placeholder: apptext.T("搜索进程名称或目录"), TestID: "diag-process-query",
				Value: b.query.Get, OnChange: func(v string) {
					b.a.scrollStashFor("settingsDiagnostics:processes").Reset()
					b.query.Set(v)
					b.page.Set(1)
				},
				Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0)}},
			ui.Button{Text: apptext.T("刷新"), TestID: "diag-process-refresh", Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: b.a.diagRefresh},
		}},
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
			ui.Checkbox{Text: apptext.T("选择本页"), TestID: "diag-process-select-page",
				Checked:       func() bool { n, total := b.pageSelection(); return total > 0 && n == total },
				Indeterminate: func() bool { n, total := b.pageSelection(); return n > 0 && n < total },
				Disabled:      func() bool { _, total := b.pageSelection(); return total == 0 },
				OnChange:      func(on bool) { rows, _, _ := b.pageRows(); b.selectRows(rows, on) }},
			core.View{Style: core.Style{FlexGrow: 1}},
			core.Text{ContentFunc: func() string { return apptext.T("共 %d 个进程", len(b.rows())) },
				Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
		}},
		b.a.scrollStashFor("settingsDiagnostics:processes").Bind(cx, core.Scroll{TestID: "settings-page", Style: ui.FillRest,
			Children: []core.Node{core.View{Style: core.Style{Padding: core.Edges{Right: scrollbarGutter}}, Children: []core.Node{
				core.Show{When: func() bool { return len(b.rows()) == 0 }, Then: func(cx *core.Scope) core.Node {
					return core.View{Style: core.Style{Gap: 4, Padding: core.Symmetric(24, 2)}, Children: []core.Node{
						ui.Text(apptext.T("没有匹配的进程"), 12.5, ui.Regular, colors.Text),
						ui.Text(apptext.T("打开会话或终端后会出现在这里。"), 11, ui.Regular, colors.Muted),
					}}
				}},
				core.Each(func() []procInfo { rows, _, _ := b.pageRows(); return rows }, diagProcessKey,
					func(cx *core.Scope, p func() procInfo, _ func() int) core.Node { return b.row(cx, p) }),
			}}}}),
		core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, JustifyContent: core.JustifySpaceBetween, Gap: 6}, Children: []core.Node{
			core.Text{ContentFunc: func() string {
				_, page, pages := b.pageRows()
				return apptext.T("第 %d / %d 页 · 每页 %d 条", page, pages, diagProcessPageSize)
			},
				Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
			ui.Pagination{Page: func() int { _, page, _ := b.pageRows(); return page }, TotalPages: func() int { _, _, pages := b.pageRows(); return pages },
				VisiblePages: 3, Label: apptext.T("进程分页"), PreviousLabel: apptext.T("上一页"), NextLabel: apptext.T("下一页"),
				TestID: "diag-process-pages", OnChange: func(page int) {
					b.a.scrollStashFor("settingsDiagnostics:processes").Reset()
					b.page.Set(page)
				}},
		}},
		core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
			core.Text{ContentFunc: func() string { return apptext.T("已选择 %d 个进程", len(b.picked())) },
				Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
			core.View{Style: core.Style{FlexGrow: 1}},
			ui.Button{Text: apptext.T("取消选择"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "diag-process-clear-selection",
				Disabled: func() bool { return len(b.picked()) == 0 }, OnPress: func() { b.selected.Set(map[string]bool{}) }},
			ui.Button{Text: apptext.T("复制所选"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "diag-process-copy-selected",
				Disabled: func() bool { return len(b.picked()) == 0 }, OnPress: func() {
					var records []string
					for _, p := range b.picked() {
						records = append(records, diagProcessText(p))
					}
					b.a.copyText(strings.Join(records, "\n\n"), "进程")
				}},
			ui.Button{Text: apptext.T("停止所选"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "diag-process-stop-selected",
				Disabled: func() bool { return len(b.picked()) == 0 }, OnPress: b.askStop},
		}},
	}}
}

func (b *diagProcessBrowser) row(cx *core.Scope, p func() procInfo) core.Node {
	colors := ui.ColorsOf(cx)
	expanded := core.NewSignal(cx, false)
	id := p().Kind + "-" + p().ID
	return core.View{TestID: "diag-process-row-" + id, StyleFunc: func() core.Style {
		return core.Style{Gap: 4, Padding: core.Symmetric(8, 2), Borders: core.Edges{Bottom: 1}, BorderColors: core.EdgeColors{Bottom: colors.Now().Line}}
	}, Children: []core.Node{
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
			ui.Checkbox{LabelFunc: func() string { return apptext.T("选择 %s", p().Name) }, TestID: "diag-process-select-" + id,
				Checked: func() bool { return b.selected.Get()[diagProcessKey(p())] }, Disabled: func() bool { return !p().CanStop },
				OnChange: func(on bool) { b.selectRows([]procInfo{p()}, on) }},
			core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
				core.Text{ContentFunc: func() string { return p().Name }, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FontSize: 12.5, LineHeight: 18}, StyleFunc: ui.Colored(colors.Text)},
				core.Text{ContentFunc: func() string {
					text := diagProcessKind(p().Kind)
					if p().PID > 0 {
						text += fmt.Sprintf(" · PID %d", p().PID)
					}
					return text
				}, Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
			}},
			core.Dynamic(func(cx *core.Scope) core.Node { return diagStateBadge(p().State) }),
			ui.Button{Text: apptext.T("详情"), TestID: "diag-process-details-" + id, Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				OnPress: func() { expanded.Update(func(v bool) bool { return !v }) }},
			ui.Button{Text: apptext.T("停止"), TestID: "diag-stop-" + id, Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				Disabled: func() bool { return !p().CanStop }, OnPress: func() { b.a.askStopProcess(p()) }},
		}},
		core.Show{When: expanded.Get, Then: func(cx *core.Scope) core.Node {
			return core.View{Style: core.Style{Gap: 4, Padding: core.Edges{Left: 24, Bottom: 4}}, Children: []core.Node{
				core.Text{ContentFunc: func() string { return diagProcessText(p()) },
					Style: core.Style{FontSize: 11, LineHeight: 17}, StyleFunc: ui.Colored(colors.Muted)},
				ui.Button{Text: apptext.T("复制"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
					Style:   core.Style{AlignSelf: core.AlignStart},
					OnPress: func() { b.a.copyText(diagProcessText(p()), "进程") }},
			}}
		}},
	}}
}

func diagProcessKind(kind string) string {
	switch kind {
	case "shell":
		return apptext.T("终端")
	case "warm", "warm-acp":
		return apptext.T("预热")
	default:
		return apptext.T("会话")
	}
}

func diagProcessText(p procInfo) string {
	text := fmt.Sprintf("%s · %s · %s", p.Name, diagProcessKind(p.Kind), apptext.T(p.State))
	if p.PID > 0 {
		text += fmt.Sprintf(" · PID %d", p.PID)
	}
	if p.Detail != "" {
		text += "\n" + p.Detail
	}
	if p.Stderr != "" {
		lines := strings.Split(p.Stderr, "\n")
		for i := range lines {
			lines[i] = redactDiagText(lines[i])
		}
		text += "\n" + strings.Join(lines, "\n")
	}
	return text
}

func (b *diagProcessBrowser) askStop() {
	picked := b.picked()
	if len(picked) == 0 {
		return
	}
	b.a.askConfirm(apptext.T("停止选中的 %d 个进程？", len(picked)),
		apptext.T("正在执行的回合和终端命令会中断；会话与转录保留，预热进程会在需要时重新启动。"), apptext.T("停止"),
		func() { b.a.stopDiagProcesses(picked); b.selected.Set(map[string]bool{}) })
}

// Recheck ownership and identity after confirmation; rows can disappear or
// restart while the dialog is open. Never stop a replacement engine.
func (a *app) stopDiagProcesses(picked []procInfo) {
	live := make(map[string]procInfo)
	for _, p := range a.processList() {
		if p.CanStop {
			live[diagProcessKey(p)] = p
		}
	}
	for _, p := range picked {
		if current, ok := live[diagProcessKey(p)]; ok {
			a.stopProcess(current)
		}
	}
}
