//go:build !js && !android && !ios

package orchestration

import (
	"context"
	"errors"
	"fmt"
	"time"
)

func (e *Engine) StartWorkflow(ctx context.Context, scope Scope, request WorkflowRequest, profiles []Profile, defaults Selection, baseCommit string, checks ...ProjectCheck) (WorkflowStatus, error) {
	run, tasks, err := buildWorkflow(scope, request, profiles, defaults, baseCommit, checks...)
	if err != nil {
		return WorkflowStatus{}, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.fault != nil {
		return WorkflowStatus{}, e.fault
	}
	if e.closed || e.lifetime.Err() != nil {
		return WorkflowStatus{}, errors.New("orchestration is closed")
	}
	store, ok := e.store.(WorkflowStore)
	if !ok {
		return WorkflowStatus{}, errors.New("workflow persistence unavailable")
	}
	run, created, err := store.CreateWorkflow(ctx, run, tasks, 32)
	if err != nil {
		return WorkflowStatus{}, err
	}
	if created {
		runctx, cancel := context.WithDeadline(e.lifetime, run.Deadline)
		e.wg.Add(1)
		go func() { defer cancel(); e.runWorkflow(runctx, run.Scope.Owner, run.ID) }()
		e.notify()
	}
	status, err := e.workflowSnapshot(ctx, scope.Owner, run.ID, true)
	if status.Run.ID == "" {
		// Admission already committed. Preserve its receipt if reading the
		// snapshot fails so callers can recover by workflow ID.
		status.Run = run
	}
	return status, err
}

// Callers hold e.mu so task and workflow projections describe one transition.
func (e *Engine) workflowSnapshot(ctx context.Context, owner, id string, compact bool) (WorkflowStatus, error) {
	store, ok := e.store.(WorkflowStore)
	if !ok {
		return WorkflowStatus{}, ErrNotFound
	}
	run, err := store.GetWorkflow(ctx, owner, id)
	status := WorkflowStatus{Run: run}
	if err != nil {
		return status, err
	}
	for _, node := range run.Nodes {
		task, err := e.store.Get(ctx, owner, node.TaskID)
		if err != nil {
			return status, err
		}
		if compact {
			task.Output = bounded(task.Output, 16<<10)
		}
		status.Tasks = append(status.Tasks, task)
	}
	return status, nil
}
func (e *Engine) WorkflowStatus(ctx context.Context, owner, id string) (WorkflowStatus, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.workflowSnapshot(ctx, owner, id, true)
}
func (e *Engine) saveWorkflow(ctx context.Context, run Workflow) error {
	run.Revision++
	run.UpdatedAt = time.Now().UTC()
	if err := e.store.(WorkflowStore).SaveWorkflow(ctx, run); err != nil {
		return err
	}
	e.notify()
	return nil
}
func (e *Engine) CancelWorkflow(ctx context.Context, owner, id string) (WorkflowStatus, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	status, err := e.workflowSnapshot(ctx, owner, id, true)
	if err != nil || status.Run.State.Terminal() || status.Run.State == Stopping {
		return status, err
	}
	status.Run.State = Stopping
	status.Run.Error = "workflow cancellation requested"
	if err = e.saveWorkflow(ctx, status.Run); err != nil {
		return status, err
	}
	return e.workflowSnapshot(ctx, owner, id, true)
}
func (e *Engine) WaitWorkflow(ctx context.Context, owner, id string) (WorkflowStatus, error) {
	for {
		e.mu.Lock()
		changed := e.changed
		status, err := e.workflowSnapshot(ctx, owner, id, true)
		fault := e.fault
		e.mu.Unlock()
		if err != nil || status.Run.State.Terminal() {
			return status, err
		}
		if fault != nil {
			return status, fault
		}
		select {
		case <-ctx.Done():
			return status, ctx.Err()
		case <-changed:
		}
	}
}
func (e *Engine) runWorkflow(ctx context.Context, owner, id string) {
	defer e.wg.Done()
	for {
		// A deadline cancels launches, not the final durable cancellation receipt.
		writeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		e.mu.Lock()
		if e.fault != nil {
			e.mu.Unlock()
			cancel()
			return
		}
		progress, finished, err := e.advanceWorkflow(writeCtx, ctx, owner, id)
		changed := e.changed
		if err != nil {
			e.fault = fmt.Errorf("workflow persistence failed; dispatch stopped: %w", err)
			e.cancel()
			e.notify()
		}
		e.mu.Unlock()
		cancel()
		if err != nil || finished {
			return
		}
		if progress {
			continue
		}
		if ctx.Err() != nil {
			// Cancellation has already been persisted. Wait for child stop
			// receipts; selecting the cancelled context here would spin.
			<-changed
		} else {
			select {
			case <-changed:
			case <-ctx.Done():
			}
		}
	}
}

func (e *Engine) advanceWorkflow(ctx, lifetime context.Context, owner, id string) (bool, bool, error) {
	status, err := e.workflowSnapshot(ctx, owner, id, false)
	if err != nil {
		return false, false, err
	}
	run := status.Run
	if run.State.Terminal() {
		return false, true, nil
	}
	if lifetime.Err() != nil && run.State != Stopping {
		run.State, run.Error = Stopping, lifetime.Err().Error()
		return true, false, e.saveWorkflow(ctx, run)
	}
	byNode := make(map[string]Task, len(run.Nodes))
	for i, node := range run.Nodes {
		byNode[node.ID] = status.Tasks[i]
	}
	allDone := true
	for i, node := range run.Nodes {
		task := status.Tasks[i]
		if task.State.Terminal() {
			continue
		}
		allDone = false
		if run.State == Stopping {
			if task.State == Pending {
				task.State, task.Stopped, task.Error = Cancelled, true, "workflow cancelled before dispatch"
				return true, false, e.change(ctx, task)
			}
			if task.State != Stopping {
				task.State = Stopping
				if err := e.change(ctx, task); err != nil {
					return false, false, err
				}
				if cancel := e.running[task.ID]; cancel != nil {
					cancel()
				}
				return true, false, nil
			}
			continue
		}
		if task.State != Pending {
			continue
		}
		ready, blocked := true, false
		var reports []TaskReport
		for _, dep := range node.DependsOn {
			input := byNode[dep]
			if !input.State.Terminal() {
				ready = false
				continue
			}
			if input.State == Unknown || !input.Stopped || (!node.Always && input.State != Completed) {
				blocked = true
			}
			reports = append(reports, TaskReport{TaskID: input.ID, Revision: input.Revision, State: input.State, Output: bounded(input.Output, 16<<10), OutputBytes: len(input.Output), Truncated: len(input.Output) > 16<<10, Error: input.Error})
		}
		if blocked {
			task.State, task.Stopped, task.Error = Blocked, true, "dependency failed or execution stop remains unresolved"
			return true, false, e.change(ctx, task)
		}
		if !ready {
			continue
		}
		if run.Template == "implement_review" && task.Role != "implement" {
			writer := byNode["implement"]
			if writer.State != Completed || !writer.Stopped || ValidateArtifact(writer, writer.Artifact) != nil {
				task.State, task.Stopped, task.Error = Blocked, true, "implementation has no valid immutable candidate"
				return true, false, e.change(ctx, task)
			}
			artifact := *writer.Artifact
			artifact.Paths = append([]string(nil), writer.Artifact.Paths...)
			task.InputArtifact = &artifact
			task.InputCommit = artifact.Commit
		}
		task.Reports = reports
		if len(ExecutionPrompt(task)) > 128<<10 {
			task.State, task.Stopped, task.Error = Blocked, true, "dependency report context exceeds 128 KiB"
			return true, false, e.change(ctx, task)
		}
		task, err = e.store.(WorkflowStore).ActivateTask(ctx, task, 4)
		if errors.Is(err, ErrCapacity) {
			continue
		}
		if err != nil {
			return false, false, err
		}
		runctx, cancel := context.WithDeadline(lifetime, task.Deadline)
		e.running[task.ID] = cancel
		e.wg.Add(1)
		go e.run(runctx, task)
		e.notify()
		return true, false, nil
	}
	if !allDone {
		return false, false, nil
	}
	final := Completed
	for _, task := range status.Tasks {
		if task.State == Unknown {
			final = Unknown
			break
		}
		if task.State != Completed {
			final = Failed
		}
	}
	if final != Unknown && run.State == Stopping {
		final = Cancelled
	}
	run.State = final
	if final == Failed {
		run.Error = "one or more workflow steps failed or were blocked"
	}
	return true, true, e.saveWorkflow(ctx, run)
}
