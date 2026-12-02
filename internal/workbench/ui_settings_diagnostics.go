//go:build !js && !android && !ios

package workbench

// The settings window: a rail of sections beside the section's rows. Each
// row says what it is in a line and why in a quieter one, and the control
// sits at its end, so a section reads top to bottom.

import (
	"fmt"
	"path/filepath"
	"runtime"
	"strings"

	"example.com/pideck/internal/appinfo"
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/crashlog"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// settingsDiagnostics keeps navigation and browser state outside the live
// snapshots, so polling cannot reset an input, selection, page or scroll.
func (a *app) settingsDiagnostics(cx *core.Scope) core.Node {
	panel := core.NewSignal(cx, "logs")
	logs := a.newDiagBrowser(cx)
	processes := a.newDiagProcessBrowser(cx)
	return core.View{Style: ui.FillRest.Merge(core.Style{Gap: 8, Padding: core.Edges{Top: 4, Bottom: 12}}), Children: []core.Node{
		ui.Tabs[string]{Variant: ui.TabsUnderline, Size: ui.SizeSmall, Label: apptext.T("诊断"), TestID: "diag-tabs",
			Value: panel.Get, OnChange: panel.Set, Options: []ui.Option[string]{
				{Value: "logs", Label: apptext.T("日志"), TestID: "diag-tab-logs"},
				{Value: "processes", Label: apptext.T("进程"), TestID: "diag-tab-processes"},
				{Value: "runtime", Label: apptext.T("运行与报告"), TestID: "diag-tab-runtime"},
			}},
		core.Show{When: func() bool { return panel.Get() == "logs" }, Then: func(cx *core.Scope) core.Node { return logs.view(cx) }},
		core.Show{When: func() bool { return panel.Get() == "processes" }, Then: func(cx *core.Scope) core.Node { return processes.view(cx) }},
		core.Show{When: func() bool { return panel.Get() == "runtime" }, Then: func(cx *core.Scope) core.Node {
			return a.scrollStashFor("settingsDiagnostics:runtime").Bind(cx, core.Scroll{TestID: "settings-page", Style: ui.FillRest,
				Children: []core.Node{core.View{Style: core.Style{Gap: 8, Padding: core.Edges{Right: scrollbarGutter, Bottom: 12}}, Children: []core.Node{
					a.diagActions(), a.diagRuntimeGroup(), a.diagCrashGroup(), a.trajectorySetting(),
				}}}})
		}},
	}}
}

// diagRuntimeGroup is the version, then what this process holds right now.
func (a *app) diagRuntimeGroup() core.Node {
	return setGroup("运行",
		setRow("版本", fmt.Sprintf("%s · %s/%s · Go %s", appinfo.Version, runtime.GOOS, runtime.GOARCH, runtime.Version()), nil),
		setDivider(),
		core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			m := a.diagMem.Get()
			share := float32(0)
			if m.HeapSys > 0 {
				share = float32(float64(m.HeapAlloc) * 100 / float64(m.HeapSys))
			}
			return core.View{Style: core.Style{Gap: 9, Padding: core.Symmetric(8, 2)}, Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignEnd, Gap: 16}, Children: []core.Node{
					diagFigure("已用", memText(m.HeapAlloc), colors.Text, colors.Faint),
					diagFigure("已提交", memText(m.HeapSys), colors.Text, colors.Faint),
					diagFigure("空闲", memText(m.HeapIdle), colors.Muted, colors.Faint),
					diagFigure("goroutine", fmt.Sprint(m.Goroutines), colors.Text, colors.Faint),
					diagFigure("已运行", duration(m.Uptime), colors.Text, colors.Faint),
				}},
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 12}, Children: []core.Node{
					core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0)}, Children: []core.Node{
						ui.Progress{Value: func() float32 { return share }, Label: apptext.T("堆占用"), TestID: "diag-heap"},
					}},
					ui.Button{Text: apptext.T("释放内存"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
						TestID: "diag-release", OnPress: a.releaseMemory},
				}},
			}}
		}),
	)
}

// diagFigure is one number of the runtime row: what it is above, its value
// below.
func diagFigure(label, value string, valueColor, labelColor func() core.Color) core.Node {
	return core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), Gap: 1}, Children: []core.Node{
		ui.Text(apptext.T(label), 9.5, ui.Regular, labelColor),
		ui.Text(value, 13, ui.Semibold, valueColor),
	}}
}

// memText says a heap size the way a dashboard reads: fractions of a
// gigabyte once it is one, whole megabytes below.
func memText(bytes uint64) string {
	if bytes >= 1<<30 {
		return fmt.Sprintf("%.2f GB", float64(bytes)/(1<<30))
	}
	return fmt.Sprintf("%.0f MB", float64(bytes)/(1<<20))
}

// diagStateBadge is a process state as one capsule.
func diagStateBadge(state string) core.Node {
	variant := ui.BadgeNeutral
	switch state {
	case "运行中":
		variant = ui.BadgeAccent
	case "启动中", "等待":
		variant = ui.BadgeWarn
	case "失败":
		variant = ui.BadgeDanger
	}
	return ui.Badge{Text: apptext.T(state), Variant: variant}
}

// askStopProcess confirms ending a process before it is ended.
func (a *app) askStopProcess(p procInfo) {
	stop := func() { a.stopDiagProcesses([]procInfo{p}) }
	if p.Kind == "warm" || p.Kind == "warm-acp" {
		a.askConfirm(apptext.T("结束预热进程"), fmt.Sprintf(apptext.T(
			"%s 的预热进程会被结束，下次需要时重新启动。"), p.Name), apptext.T("停止"), stop)
		return
	}
	if p.Kind == "pi" {
		a.askConfirm(apptext.T("停止会话进程"), fmt.Sprintf(apptext.T(
			"%s 的 pi 进程会被结束，正在执行的回合会中断；会话与转录保留，下次发消息会重新启动。"), p.Name), apptext.T("停止"), stop)
		return
	}
	a.askConfirm(apptext.T("关闭终端"), fmt.Sprintf(apptext.T("%s 的终端会被关闭，正在运行的命令会中断。"), p.Name), apptext.T("停止"), stop)
}

// diagCrashGroup is the last crash, if there is one.
func (a *app) diagCrashGroup() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		snapshot := core.NewSignal(cx, (*crashSnapshot)(nil))
		loadCrashSnapshot(cx, a.dataDir, func(next crashSnapshot) { snapshot.Set(&next) })
		return core.Dynamic(func(cx *core.Scope) core.Node {
			a.langRev.Get()
			info := snapshot.Get()
			if info == nil {
				return setGroup("崩溃", ui.Text(apptext.T("正在读取…"), 12, ui.Regular, ui.ColorsOf(cx).Muted))
			}
			if path, at := info.path, info.at; path != "" {
				return setGroup("崩溃",
					setRow("最近崩溃", at.Format("2006-01-02 15:04:05")+" · "+filepath.Base(path),
						core.View{Style: core.Style{Direction: core.Row, Gap: 6}, Children: []core.Node{
							ui.Button{Text: apptext.T("查看"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "crash-view",
								OnPress: func() { a.openEditorFile(filepath.Dir(path), path) }},
							ui.Button{Text: apptext.T("打开目录"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "crash-dir",
								OnPress: func() { a.openResourcesDir(crashlog.Dir(a.dataDir)) }},
						}}),
					setDivider(),
					setRow("崩溃日志", fmt.Sprintf("共 %d 个文件；panic 时自动写入数据目录的 crashes/。", info.count), nil),
				)
			}
			return setGroup("崩溃",
				setRow("崩溃日志", "还没有崩溃记录；panic 时自动写到数据目录的 crashes/。", nil))
		})
	})
}

// diagActions are the things a bug report and a log needs.
func (a *app) diagActions() core.Node {
	return core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6, Margin: core.Edges{Top: 2}}, Children: []core.Node{
		ui.Button{Text: apptext.T("复制诊断信息"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "diag-copy",
			OnPress: func() { a.copyText(a.diagnosticText(), "诊断信息") }},
		ui.Button{Text: apptext.T("导出诊断包"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "diag-bundle",
			Busy: a.diagnosticsExporting.Get, BusyLabel: apptext.T("正在导出…"), OnPress: a.exportDiagnostics},
		ui.Button{Text: apptext.T("打开日志目录"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() {
			if dir := a.diagDir(); dir != "" {
				a.cx.OpenURL(fileURL(dir), nil)
			}
		}},
	}}
}

// detectedEditorsText names the editors found on PATH.
func (a *app) detectedEditorsText() string {
	var list []extEditor
	if a.externalEditors != nil {
		list = a.externalEditors.Get()
	}
	if len(list) == 0 {
		return apptext.T("没有在 PATH 里找到常见编辑器；可以填一个命令。")
	}
	names := make([]string, 0, len(list))
	for _, e := range list {
		names = append(names, e.Name)
	}
	return apptext.T("已找到：") + strings.Join(names, ", ")
}
