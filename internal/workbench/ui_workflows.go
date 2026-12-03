//go:build !js && !android && !ios

package workbench

import (
	"context"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/orchestration"
	"example.com/pideck/internal/viewkit"
)

func (a *app) workflowsPane() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		page := a.workflows
		formOpen := func() bool { return page.form.Get() != nil }
		project := func() string {
			if ws := a.workspaceOf(page.project.Get()); localWorkflowProject(ws) {
				return ws.Path
			}
			return ""
		}
		history := core.NewResource(cx, func() (string, bool) {
			path := project()
			return path, path != "" && !formOpen() && page.run.Get().project != path
		}, func(ctx context.Context, path string, _ core.ResourceInfo) ([]orchestration.Workflow, error) {
			ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			_, store, err := a.orchestration.open()
			if err != nil {
				return nil, err
			}
			return store.RecentWorkflows(ctx, path, 50)
		})
		detail := core.NewResource(cx, func() (workflowRef, bool) {
			ref := page.run.Get()
			return ref, ref.id != "" && ref.project == project() && !formOpen()
		}, func(ctx context.Context, ref workflowRef, _ core.ResourceInfo) (orchestration.WorkflowStatus, error) {
			ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			engine, _, err := a.orchestration.open()
			if err != nil {
				return orchestration.WorkflowStatus{}, err
			}
			return engine.WorkflowStatus(ctx, ref.owner, ref.id)
		})
		refresh := func() {
			if project() == "" || formOpen() {
				return
			}
			ref := page.run.Get()
			if ref.id != "" {
				if !detail.Loading() {
					detail.Refetch()
				}
			} else if !history.Loading() {
				history.Refetch()
			}
		}
		pageCtx := cx.Context()
		var poll func()
		poll = func() {
			if pageCtx.Err() == nil {
				refresh()
				cx.AfterFunc(2*time.Second, poll)
			}
		}
		cx.AfterFunc(2*time.Second, poll)
		cx.Effect(func() {
			page.refresh.Get()
			cx.Untrack(refresh)
		})
		return core.View{Style: ui.FillRest, Children: []core.Node{
			a.managementHeader(cx, "Agent 编排", "在项目中运行固定工作流，查看各步骤的状态与结果。", lucide.Workflow,
				ui.Button{TestID: "workflow-new", Text: apptext.T("新建工作流"), Icon: lucide.Plus,
					Disabled: func() bool { return page.busy.Get() || formOpen() }, OnPress: a.openWorkflowForm}),
			core.View{Style: core.Style{Padding: core.All(viewkit.PanelInset)}, Children: []core.Node{
				ui.Select[string]{TestID: "workflow-project", Label: apptext.T("项目"), Placeholder: apptext.T("选择项目"),
					Searchable: true, Value: project, OnChange: a.selectWorkflowProject, Disabled: page.busy.Get,
					OptionsFunc: func() []ui.Option[string] {
						var options []ui.Option[string]
						for _, ws := range a.projects() {
							if localWorkflowProject(ws) {
								options = append(options, ui.Option[string]{Value: ws.Path, Label: ws.label()})
							}
						}
						return options
					}},
			}},
			core.Dynamic(func(cx *core.Scope) core.Node {
				if draft := page.form.Get(); draft != nil {
					return a.workflowForm(cx, project, draft)
				}
				return a.workflowHistory(cx, project, history, detail, refresh)
			}),
		}}
	})
}

func (a *app) workflowHistory(cx *core.Scope, project func() string, history *core.Resource[[]orchestration.Workflow],
	detail *core.Resource[orchestration.WorkflowStatus], refresh func()) core.Node {
	page := a.workflows
	colors := ui.ColorsOf(cx)
	current := core.NewMemoFunc(cx, func() orchestration.WorkflowStatus {
		status, _ := detail.Get()
		return status
	}, func(a, b orchestration.WorkflowStatus) bool { return reflect.DeepEqual(a, b) })
	runs := core.NewMemoFunc(cx, func() []orchestration.Workflow {
		list, _ := history.Get()
		path := project()
		return slices.DeleteFunc(slices.Clone(list), func(run orchestration.Workflow) bool { return run.Scope.Project != path })
	}, func(a, b []orchestration.Workflow) bool { return reflect.DeepEqual(a, b) })
	return core.Scroll{Style: ui.FillRest, TestID: "workflow-history-scroll", Children: []core.Node{
		core.View{Style: core.Style{Gap: 10, Padding: core.Edges{Left: viewkit.PanelInset, Right: viewkit.PanelInset, Bottom: viewkit.PanelInset}}, Children: []core.Node{
			core.Dynamic(func(cx *core.Scope) core.Node {
				ref := page.run.Get()
				if ref.id == "" || ref.project != project() {
					return nil
				}
				return core.View{Style: core.Style{Gap: 8}, Children: []core.Node{
					ui.Button{Text: apptext.T("返回"), TestID: "workflow-back-history", Variant: ui.ButtonGhost, Size: ui.SizeSmall,
						Style: core.Style{AlignSelf: core.AlignStart}, OnPress: func() { page.run.Set(workflowRef{}) }},
					core.Dynamic(func(cx *core.Scope) core.Node {
						if err := detail.Err(); err != nil {
							return ui.Text(err.Error(), 12, ui.Regular, colors.Danger)
						}
						status := current.Get()
						if status.Run.ID != ref.id {
							return ui.Text(apptext.T("正在读取…"), 12, ui.Regular, colors.Muted)
						}
						return a.workflowDetails(cx, ref, status)
					}),
				}}
			}),
			core.Dynamic(func(*core.Scope) core.Node {
				if page.run.Get().id != "" && page.run.Get().project == project() {
					return nil
				}
				path := project()
				if path == "" {
					return ui.Text(apptext.T("请选择本机项目。"), 13, ui.Regular, colors.Muted)
				}
				if err := history.Err(); err != nil {
					return ui.Text(err.Error(), 12, ui.Regular, colors.Danger)
				}
				if history.State() == core.ResourcePending {
					return ui.Text(apptext.T("正在读取…"), 12, ui.Regular, colors.Muted)
				}
				return core.View{Style: core.Style{Gap: 6}, Children: []core.Node{
					core.View{Style: workflowActionsStyle(), Children: []core.Node{
						ui.Text(apptext.T("最近 50 次运行"), 13, ui.Semibold, colors.Text),
						ui.Button{Text: apptext.T("刷新"), TestID: "workflow-refresh", Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: refresh},
					}},
					core.Show{When: func() bool { return len(runs.Get()) == 0 }, Then: func(*core.Scope) core.Node {
						return ui.Text(apptext.T("这个项目还没有工作流运行记录。"), 13, ui.Regular, colors.Muted)
					}},
					core.Each(runs.Get, func(run orchestration.Workflow) string { return run.ID }, func(_ *core.Scope, get func() orchestration.Workflow, _ func() int) core.Node {
						return ui.Button{TestID: "workflow-run-" + get().ID, Variant: ui.ButtonOutline, Disabled: page.busy.Get,
							TextFunc: func() string {
								run := get()
								return workflowTemplateLabel(run.Template) + " · " + workflowStateLabel(run.State) + " · " + run.CreatedAt.Local().Format("2006-01-02 15:04:05")
							},
							OnPress: func() { run := get(); page.run.Set(workflowRef{run.Scope.Project, run.Scope.Owner, run.ID}) }}
					}),
				}}
			}),
		}},
	}}
}

func workflowActionsStyle() core.Style {
	return core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 8}
}

func (a *app) workflowDetails(cx *core.Scope, ref workflowRef, status orchestration.WorkflowStatus) core.Node {
	colors := ui.ColorsOf(cx)
	run := status.Run
	header := []core.Node{
		ui.Text(workflowTemplateLabel(run.Template)+" · "+workflowStateLabel(run.State), 15, ui.Semibold, colors.Text),
	}
	if !run.State.Terminal() && run.State != orchestration.Stopping {
		header = append(header, ui.Button{Text: apptext.T("取消工作流"), TestID: "workflow-cancel-run", Variant: ui.ButtonOutline,
			Disabled: a.workflows.busy.Get, OnPress: func() { a.cancelDesktopWorkflow(ref) }})
	}
	rows := []core.Node{
		core.View{Style: workflowActionsStyle(), Children: header},
		workflowDetailText(apptext.T("基线提交 %s", run.BaseCommit), colors.Muted),
	}
	if run.Error != "" {
		rows = append(rows, workflowDetailText(run.Error, colors.Danger))
	}
	for i, node := range run.Nodes {
		if i < len(status.Tasks) {
			rows = append(rows, a.workflowStep(cx, node, status.Tasks[i]))
		}
	}
	return core.View{TestID: "workflow-run-detail", Style: core.Style{Gap: 8, MinWidth: core.Pt(0)}, Children: rows}
}

func (a *app) workflowStep(cx *core.Scope, node orchestration.WorkflowNode, task orchestration.Task) core.Node {
	colors := ui.ColorsOf(cx)
	cfg := task.Configuration
	selection := cfg.Resolved
	if cfg.Effective != nil {
		selection = *cfg.Effective
	}
	model := strings.Join(nonEmptyWorkflowParts(selection.Backend, selection.Instance, selection.Provider, selection.Model, selection.Thinking), " / ")
	if selection.Model == "" {
		model += " · " + apptext.T("默认模型")
	}
	title := workflowStepLabel(node.ID) + " · " + workflowStateLabel(task.State)
	header := []core.Node{ui.Text(title, 13, ui.Semibold, colors.Text)}
	if worker := a.byID[task.SessionID]; worker != nil {
		header = append(header, ui.Button{Text: apptext.T("打开会话"), TestID: "workflow-open-" + node.ID, Variant: ui.ButtonGhost,
			Size: ui.SizeSmall, OnPress: func() {
				if a.byID[task.SessionID] == worker && !worker.deleting {
					a.selectSession(worker)
				}
			}})
	}
	rows := []core.Node{core.View{Style: workflowActionsStyle(), Children: header}, workflowDetailText(model, colors.Muted)}
	if len(node.DependsOn) > 0 {
		deps := make([]string, 0, len(node.DependsOn))
		for _, dep := range node.DependsOn {
			deps = append(deps, workflowStepLabel(dep))
		}
		rows = append(rows, workflowDetailText(apptext.T("依赖 %s", strings.Join(deps, " · ")), colors.Muted))
	}
	if task.Artifact != nil {
		rows = append(rows, workflowDetailText(apptext.T("候选提交 %s", task.Artifact.Commit), colors.Text))
	}
	if task.Verification != nil {
		label := apptext.T("Git diff 检查失败")
		if task.Verification.Passed {
			label = apptext.T("Git diff 检查通过")
		}
		rows = append(rows, workflowDetailText(label, colors.Muted))
	}
	if task.Error != "" {
		rows = append(rows, workflowDetailText(task.Error, colors.Danger))
	}
	if task.Output != "" {
		rows = append(rows, workflowDetailText(task.Output, colors.Text))
	}
	return core.View{TestID: "workflow-step-" + node.ID, Style: core.Style{Gap: 4, MinWidth: core.Pt(0), Padding: core.All(10), CornerRadius: 7},
		StyleFunc: ui.Filled(colors.Surface), Children: rows}
}

func nonEmptyWorkflowParts(parts ...string) []string {
	out := parts[:0]
	for _, part := range parts {
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func workflowDetailText(text string, ink func() core.Color) core.Node {
	return core.Text{Content: text, Selectable: core.SelectableOn,
		Style: core.Style{FontSize: 12, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(ink)}
}

func workflowStepLabel(id string) string {
	switch id {
	case "implement":
		return apptext.T("实现")
	case "summary":
		return apptext.T("汇总")
	default:
		return apptext.T("评审 %s", strings.TrimPrefix(id, "review-"))
	}
}

func workflowTemplateLabel(template string) string {
	switch template {
	case parallelReview:
		return apptext.T("并行评审")
	case sequentialReview:
		return apptext.T("串行评审")
	case implementReview:
		return apptext.T("实现与评审")
	default:
		return template
	}
}

func workflowStateLabel(state orchestration.State) string {
	switch state {
	case orchestration.Pending:
		return apptext.T("等待依赖")
	case orchestration.Queued:
		return apptext.T("排队中")
	case orchestration.Configuring:
		return apptext.T("启动中")
	case orchestration.Running:
		return apptext.T("运行中")
	case orchestration.Stopping:
		return apptext.T("正在停止")
	case orchestration.Completed:
		return apptext.T("已完成")
	case orchestration.Failed:
		return apptext.T("失败")
	case orchestration.Cancelled:
		return apptext.T("已取消")
	case orchestration.Blocked:
		return apptext.T("已阻塞")
	case orchestration.Unknown:
		return apptext.T("结果未知")
	default:
		return string(state)
	}
}
