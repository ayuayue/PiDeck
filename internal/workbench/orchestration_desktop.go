//go:build !js && !android && !ios

package workbench

import (
	"context"
	"errors"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"

	"example.com/pideck/internal/orchestration"
)

// Desktop grants are created by a confirmed form submission and have no
// parent session. MCP grants remain tied to an active parent turn.
const desktopWorkflowOwner = "pideck:desktop"

type workflowRef struct {
	project string
	owner   string
	id      string
}

type workflowPage struct {
	open     *core.Signal[bool]
	project  *core.Signal[string]
	form     *core.Signal[*workflowDraft]
	run      *core.Signal[workflowRef]
	busy     *core.Signal[bool]
	startErr *core.Signal[string]
	refresh  *core.Signal[uint64]
}

func newWorkflowPage(cx *core.Scope) *workflowPage {
	return &workflowPage{
		open: core.NewSignal(cx, false), project: core.NewSignal(cx, ""),
		form: core.NewSignal(cx, (*workflowDraft)(nil)), run: core.NewSignal(cx, workflowRef{}),
		busy: core.NewSignal(cx, false), startErr: core.NewSignal(cx, ""),
		refresh: core.NewSignal(cx, uint64(0)),
	}
}

func localWorkflowProject(ws *workspace) bool {
	return ws != nil && !ws.Chat && !ws.Target.remote()
}

func (a *app) openWorkflows(ws *workspace, create bool) {
	page := a.workflows
	if page == nil {
		return
	}
	if !page.busy.GetUntracked() {
		if ws == nil && (create || !page.open.GetUntracked()) {
			ws = a.activeWorkspace()
		}
		if localWorkflowProject(ws) {
			a.selectWorkflowProject(ws.Path)
		}
		if create {
			a.openWorkflowForm()
		}
	}
	a.openPane(paneWorkflows)
}

func (a *app) openWorkflowForm() {
	page := a.workflows
	if !page.busy.GetUntracked() && page.form.GetUntracked() == nil {
		page.run.Set(workflowRef{})
		page.startErr.Set("")
		page.form.Set(newWorkflowDraft(a.cx))
	}
}

func (a *app) selectWorkflowProject(project string) {
	page := a.workflows
	if page.project.GetUntracked() == project {
		return
	}
	page.project.Set(project)
	page.run.Set(workflowRef{})
	page.startErr.Set("")
	if form := page.form.GetUntracked(); form != nil {
		// Profile IDs are scoped to the project, including identical names.
		form.implement.Set("")
		form.summary.Set("")
		for _, reviewer := range form.reviewers {
			reviewer.Set("")
		}
	}
}

func (a *app) workflowProjectTrusted(project string) bool {
	ws := a.workspaceOf(project)
	return localWorkflowProject(ws) && a.projectTrusted(ws)
}

func (a *app) startDesktopWorkflow(project string, request orchestration.WorkflowRequest) {
	page := a.workflows
	if page.busy.GetUntracked() || project != page.project.GetUntracked() || !a.workflowProjectTrusted(project) {
		return
	}
	page.busy.Set(true)
	page.startErr.Set("")
	access := delegationAccess{
		scope: orchestration.Scope{
			Owner: desktopWorkflowOwner, Grant: request.RequestID, Project: project, Deadline: time.Now().Add(time.Hour),
		},
		defaults: a.delegationDefaults(),
	}
	go func() {
		ctx, cancel := context.WithTimeout(a.lifetime, 30*time.Second)
		defer cancel()
		status, err := a.submitDesktopWorkflow(ctx, access, request)
		a.cx.Post(func() {
			if status.Run.ID != "" {
				page.run.Set(workflowRef{project, status.Run.Scope.Owner, status.Run.ID})
				page.form.Set(nil)
			} else if err != nil {
				page.startErr.Set(err.Error())
			}
			page.busy.Set(false)
		})
	}()
}

func (a *app) submitDesktopWorkflow(ctx context.Context, access delegationAccess, request orchestration.WorkflowRequest) (orchestration.WorkflowStatus, error) {
	var empty orchestration.WorkflowStatus
	project := access.scope.Project
	if err := checkDelegationCheckout(ctx, project); err != nil {
		return empty, err
	}
	engine, store, err := a.orchestration.open()
	if err != nil {
		return empty, err
	}
	// Trust or project registration may have changed during the Git preflight.
	allowed := make(chan bool, 1)
	a.cx.Post(func() { allowed <- a.workflowProjectTrusted(project) })
	select {
	case <-ctx.Done():
		return empty, ctx.Err()
	case trusted := <-allowed:
		if !trusted {
			return empty, errors.New("workflow requires a trusted local project")
		}
	}
	return a.startFixedWorkflow(ctx, engine, store, access, request)
}

func (a *app) cancelDesktopWorkflow(ref workflowRef) {
	page := a.workflows
	if page.busy.GetUntracked() || ref.id == "" || ref.project != page.project.GetUntracked() {
		return
	}
	page.busy.Set(true)
	go func() {
		ctx, cancel := context.WithTimeout(a.lifetime, 10*time.Second)
		defer cancel()
		engine, _, err := a.orchestration.open()
		if err == nil {
			_, err = engine.CancelWorkflow(ctx, ref.owner, ref.id)
		}
		a.cx.Post(func() {
			page.busy.Set(false)
			if err != nil {
				a.toast(ui.ToastError, "取消工作流失败", err.Error())
			}
			page.refresh.Update(func(n uint64) uint64 { return n + 1 })
		})
	}()
}
