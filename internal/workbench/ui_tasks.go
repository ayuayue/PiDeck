//go:build !js && !android && !ios

package workbench

// The scheduled task editor and run navigation. The catalog and execution
// history live in ui_tasks_list.go.

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// taskStatusColor picks the status's color.
func taskStatusColor(colors ui.Colors, status string) core.Color {
	switch status {
	case taskOK:
		return colors.Up()
	case taskFailed, taskTimeout, taskInterrupted:
		return colors.Danger()
	case taskRunning:
		return colors.Warn()
	}
	return colors.Faint()
}

// openTaskRunSession jumps to the session a run created.
func (a *app) openTaskRunSession(run taskRun) {
	s := a.findSession(run.SessionID)
	if s == nil {
		a.toast(ui.ToastWarning, "找不到这次运行的会话", "它可能已经被删除。")
		return
	}
	a.selectSession(s)
}

// taskFormDialog edits one task. Its preset and agent choices are read off the
// UI thread each time the form opens; saving waits for the current presets.
func (a *app) taskFormDialog() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		presets := a.acpPresetChoices(cx, func() bool { return a.taskFormOpen.Get() && a.taskBackend.Get() == "acp" })
		agents := a.agentFileChoices(cx, a.taskFormOpen.Get)
		return a.taskFormBody(presets, agents)
	})
}

func (a *app) taskFormBody(presets *core.Resource[[]acpPreset], agents *core.Resource[agentFileSnapshot]) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		_ = a.langRev.Get()
		fieldStyle := core.Style{Height: core.Pt(30), Padding: core.Symmetric(0, 8), CornerRadius: 6, FontSize: 11.5, Overflow: core.Hidden,
			Color: colors.Text(), PlaceholderColor: colors.Muted(), Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder()}
		chip := func(on func() bool, label, testID string, press func()) core.Node {
			return core.View{OnPress: func(core.PressEvent) { press() }, Role: core.RoleRadio, Label: label, TestID: testID,
				StyleFunc: func() core.Style {
					st := core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Height: core.Pt(24), MaxWidth: core.Pct(100),
						Padding: core.Symmetric(0, 9), CornerRadius: 12, Hover: &core.Style{Background: colors.Hover()}}
					if on() {
						st.Background = colors.Pressed()
					}
					return st
				},
				Children: []core.Node{core.Text{Content: apptext.T(label), MaxLines: 1,
					Style:     core.Style{FontSize: 10.5, FontWeight: ui.Medium, FlexShrink: 1, MinWidth: core.Pt(0)},
					StyleFunc: ui.Colored(colors.Text)}}}
		}
		cronChip := func(label, expr string) core.Node {
			return chip(func() bool { return a.taskCron.Get() == expr }, label, "task-cron-"+expr,
				func() { a.taskCron.Set(expr) })
		}
		var projectChips []core.Node
		for _, ws := range a.workspaces.Get() {
			w := ws
			projectChips = append(projectChips, chip(func() bool { return a.taskProject.Get() == w.Path },
				w.label(), "task-project-"+w.Path, func() { a.taskProject.Set(w.Path) }))
		}
		var backendChips []core.Node
		backendChips = append(backendChips,
			chip(func() bool { return a.taskBackend.Get() != "acp" }, "pi", "task-backend-pi",
				func() { a.taskBackend.Set("pi") }),
			chip(func() bool { return a.taskBackend.Get() == "acp" }, "ACP", "task-backend-acp",
				func() { a.taskBackend.Set("acp") }),
		)
		loadingChip := func() core.Node {
			return ui.Text(apptext.T("正在读取…"), 10.5, ui.Regular, colors.Muted)
		}
		presetChips := func() []core.Node {
			if presets.Loading() {
				return []core.Node{loadingChip()}
			}
			var out []core.Node
			for _, p := range acpPresetOptions(presets) {
				preset := p
				out = append(out, chip(func() bool { return a.taskPreset.Get() == preset.ID },
					preset.Name, "task-preset-"+preset.ID, func() { a.taskPreset.Set(preset.ID) }))
			}
			return out
		}
		personaChips := func() []core.Node {
			out := []core.Node{chip(func() bool { return a.taskPersona.Get() == "" },
				"不使用", "task-persona-none", func() { a.taskPersona.Set("") })}
			if agents.Loading() {
				return append(out, loadingChip())
			}
			for _, p := range a.agentOptions(agents) {
				agent := p
				out = append(out, chip(func() bool { return a.taskPersona.Get() == agent.ID },
					agent.Name, "task-persona-"+agent.ID, func() { a.taskPersona.Set(agent.ID) }))
			}
			return out
		}
		saveBusy := func() bool {
			_ = a.taskRev.Get()
			return a.taskSaving || (a.taskBackend.Get() == "acp" && presets.Loading())
		}

		return ui.Dialog{
			Open:         a.taskFormOpen.Get,
			OnOpenChange: func(open bool, _ base.Reason) { a.taskFormOpen.Set(open) },
			TitleFunc: func() string {
				if a.taskEditID.Get() != "" {
					return apptext.T("编辑定时任务")
				}
				return apptext.T("新建定时任务")
			},
			TestID: "task-form",
			Style:  core.Style{Width: a.dialogWidth(viewkit.DialogEditorWidth)},
			Children: []core.Node{core.Scroll{TestID: "task-form-scroll", Style: core.Style{MinHeight: core.Pt(0), FlexShrink: 1}, Children: []core.Node{
				core.View{Style: core.Style{Gap: 12, Padding: core.Edges{Right: scrollbarGutter, Bottom: 4}}, Children: []core.Node{
					core.View{Style: core.Style{Gap: 4}, Children: []core.Node{
						ui.Text(apptext.T("任务名称"), 10.5, ui.Medium, colors.Muted),
						core.Input{Value: a.taskName.Get, OnChange: a.taskName.Set, Placeholder: apptext.T("例如：每天整理变更"),
							Label: apptext.T("任务名称"), TestID: "task-field-name", Style: fieldStyle},
					}},
					core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 10}, Children: []core.Node{
						core.View{Style: core.Style{FlexGrow: 1, FlexBasis: core.Pt(230), MinWidth: core.Pt(0), Gap: 4}, Children: []core.Node{
							ui.Text(apptext.T("cron 表达式"), 10.5, ui.Medium, colors.Muted),
							core.Input{Value: a.taskCron.Get, OnChange: a.taskCron.Set, Placeholder: "0 9 * * *",
								Label: apptext.T("cron 表达式"), TestID: "task-field-cron",
								Style: fieldStyle.Merge(core.Style{FontFamily: viewkit.MonoFont()})},
						}},
						core.View{Style: core.Style{Width: core.Pt(120), Gap: 4}, Children: []core.Node{
							ui.Text(apptext.T("超时分钟"), 10.5, ui.Medium, colors.Muted),
							core.Input{Value: a.taskTimeout.Get, OnChange: a.taskTimeout.Set, Placeholder: "30",
								Label: apptext.T("超时分钟"), TestID: "task-field-timeout", Style: fieldStyle},
						}},
					}},
					core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 4}, Children: []core.Node{
						ui.Text(apptext.T("常用"), 9.5, ui.Regular, colors.Muted),
						cronChip("每小时", "0 * * * *"),
						cronChip("每天 9 点", "0 9 * * *"),
						cronChip("工作日 9 点", "0 9 * * 1-5"),
						cronChip("每周一 9 点", "0 9 * * 1"),
						cronChip("每月 1 号", "0 0 1 * *"),
					}},
					core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 4}, Children: append([]core.Node{
						ui.Text(apptext.T("项目"), 9.5, ui.Regular, colors.Muted)}, projectChips...)},
					core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 4}, Children: append([]core.Node{
						ui.Text(apptext.T("后端"), 9.5, ui.Regular, colors.Muted)}, backendChips...)},
					core.Show{When: func() bool { return a.taskBackend.Get() == "acp" }, Then: func(*core.Scope) core.Node {
						return core.Dynamic(func(*core.Scope) core.Node {
							return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 4},
								Children: append([]core.Node{ui.Text(apptext.T("ACP 预设"), 9.5, ui.Regular, colors.Muted)}, presetChips()...)}
						})
					}},
					core.Dynamic(func(*core.Scope) core.Node {
						return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 4}, Children: append([]core.Node{
							ui.Text(apptext.T("智能体"), 9.5, ui.Regular, colors.Muted)}, personaChips()...)}
					}),
					core.View{Style: core.Style{Gap: 4}, Children: []core.Node{
						ui.Text(apptext.T("任务提示词"), 10.5, ui.Medium, colors.Muted),
						core.Input{Value: a.taskPrompt.Get, OnChange: a.taskPrompt.Set, Multiline: true,
							Placeholder: apptext.T("每次运行时发给会话的提示词。"),
							Label:       apptext.T("任务提示词"), TestID: "task-field-prompt",
							Style: core.Style{MinHeight: core.Pt(130), Padding: core.Symmetric(7, 9), CornerRadius: 6, FontSize: 12,
								LineHeight: 18, Color: colors.Text(), PlaceholderColor: colors.Muted(), Background: colors.Field(),
								BorderWidth: 1, BorderColor: colors.FieldBorder()}},
					}},
				}}}}},
			Footer: []core.Node{core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0), Gap: 10}, Children: []core.Node{
				core.Show{When: func() bool { return strings.TrimSpace(a.taskErr.Get()) != "" }, Then: func(*core.Scope) core.Node {
					return core.Text{ContentFunc: a.taskErr.Get, TestID: "task-form-error", Style: core.Style{FontSize: 10.5},
						StyleFunc: ui.Colored(colors.Danger)}
				}},
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 8}, Children: []core.Node{
					core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, FlexGrow: 1, Gap: 8}, Children: []core.Node{
						ui.Switch{Checked: a.taskEnabled.Get, Label: apptext.T("保存后立即启用"), TestID: "task-field-enabled",
							OnChange: a.taskEnabled.Set},
						ui.Text(apptext.T("保存后立即启用"), 10.5, ui.Regular, colors.Muted),
					}},
					ui.Button{Text: apptext.T("取消"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
						OnPress: func() { a.taskFormOpen.Set(false) }},
					ui.Button{Text: apptext.T("保存任务"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "task-save",
						Busy: saveBusy, OnPress: func() { a.saveTaskForm(acpPresetOptions(presets)) }},
				}},
			}}},
		}
	})
}
