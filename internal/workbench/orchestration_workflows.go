//go:build !js && !android && !ios

package workbench

import (
	"context"
	"errors"
	"fmt"
	"time"

	"example.com/pideck/internal/orchestration"
	"example.com/pideck/internal/orchstore"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type orchestrationAccess func(context.Context, bool) (delegationAccess, *orchestration.Engine, *orchstore.Store, error)

func (a *app) startFixedWorkflow(ctx context.Context, engine *orchestration.Engine, store *orchstore.Store, access delegationAccess, in orchestration.WorkflowRequest) (orchestration.WorkflowStatus, error) {
	profiles, err := store.Profiles(ctx, access.scope.Project)
	if err != nil {
		return orchestration.WorkflowStatus{}, err
	}
	baseCommit, err := delegationGit(ctx, access.scope.Project, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		return orchestration.WorkflowStatus{}, fmt.Errorf("freeze workflow commit: %w", err)
	}
	var checks []orchestration.ProjectCheck
	if len(in.CheckIDs) != 0 {
		checks, err = a.projectChecks(access.scope.Project)
		if err != nil {
			return orchestration.WorkflowStatus{}, err
		}
	}
	return engine.StartWorkflow(ctx, access.scope, in, profiles, access.defaults, baseCommit, checks...)
}

func (a *app) addWorkflowTools(server *mcp.Server, access orchestrationAccess) {
	a.addAcceptanceTool(server, access)
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_workflow_start", Description: "Start a fixed workflow: parallel_review or sequential_review runs 1-4 reviewers plus summary over one frozen commit. implement_review requires implementation and 1-32 codePaths: one writer creates a host-captured candidate; reviewers and summary materialize its exact immutable commit. Only built-in Git diff --check runs by default. Optional checkIds select up to four project checks from the host registry: their definitions are frozen and each command needs human approval bound to the candidate before execution. Checks run in separate worktrees before reviewers; failure blocks review. implement_review reviewers must return candidate-bound review.v1 JSON; rejection or blocking findings fail the gate. Candidate capture and passing checks/reviews do not mean code acceptance. Every agent step has an independent model/profile confirmed before prompting. Stable requestId makes retries idempotent. All steps reserve the parent turn's 32-task budget atomically; waiting steps use no execution slots. A failed step keeps the workflow failed even when the summary succeeds. Read-only instructions are not an OS sandbox; all worktrees are retained. No arbitrary DAG, repair, auto-merge or recursive delegation."}, func(ctx context.Context, _ *mcp.CallToolRequest, in orchestration.WorkflowRequest) (*mcp.CallToolResult, orchestration.WorkflowStatus, error) {
		scope, engine, store, err := access(ctx, true)
		if err != nil {
			return nil, orchestration.WorkflowStatus{}, err
		}
		status, err := a.startFixedWorkflow(ctx, engine, store, scope, in)
		return nil, status, err
	})
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_workflow_status", Description: "Read an owned workflow and its dependency/task states without starting agents. Step outputs are capped at 16 KiB with an explicit truncation marker; orchestration_status can read the full task output. Completion is report execution, not code acceptance."}, func(ctx context.Context, _ *mcp.CallToolRequest, in delegationID) (*mcp.CallToolResult, orchestration.WorkflowStatus, error) {
		scope, engine, _, err := access(ctx, false)
		if err != nil {
			return nil, orchestration.WorkflowStatus{}, err
		}
		status, err := engine.WorkflowStatus(ctx, scope.scope.Owner, in.ID)
		return nil, status, err
	})
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_workflow_wait", Description: "Wait 1-60 seconds for an owned workflow. A read timeout returns current state and does not cancel execution. Restarted or unresolved workflows are never automatically replayed."}, func(ctx context.Context, _ *mcp.CallToolRequest, in delegationWait) (*mcp.CallToolResult, orchestration.WorkflowStatus, error) {
		scope, engine, _, err := access(ctx, false)
		if err != nil {
			return nil, orchestration.WorkflowStatus{}, err
		}
		seconds := in.Seconds
		if seconds == 0 {
			seconds = 30
		}
		if seconds < 1 || seconds > 60 {
			return nil, orchestration.WorkflowStatus{}, errors.New("seconds must be between 1 and 60")
		}
		wait, cancel := context.WithTimeout(ctx, time.Duration(seconds)*time.Second)
		defer cancel()
		status, err := engine.WaitWorkflow(wait, scope.scope.Owner, in.ID)
		if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
			err = nil
		}
		return nil, status, err
	})
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_workflow_cancel", Description: "Durably cancel an owned workflow: stop future dispatch, cancel waiting steps, request active worker stops and await their receipts. Stopping does not prove exit; outcome_unknown retains capacity and requires investigation."}, func(ctx context.Context, _ *mcp.CallToolRequest, in delegationID) (*mcp.CallToolResult, orchestration.WorkflowStatus, error) {
		scope, engine, _, err := access(ctx, false)
		if err != nil {
			return nil, orchestration.WorkflowStatus{}, err
		}
		status, err := engine.CancelWorkflow(ctx, scope.scope.Owner, in.ID)
		return nil, status, err
	})
}
