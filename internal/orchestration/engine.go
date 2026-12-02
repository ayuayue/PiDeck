//go:build !js && !android && !ios

package orchestration

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"
	"unicode/utf8"
)

// Engine serializes durable transitions; executors run outside its lock.
// There is no automatic replay of a prompt after host restart.
type Engine struct {
	mu       sync.Mutex
	store    Store
	executor Executor
	lifetime context.Context
	cancel   context.CancelFunc
	running  map[string]context.CancelFunc
	changed  chan struct{}
	wg       sync.WaitGroup
	closed   bool
	fault    error
}

func New(ctx context.Context, store Store, executor Executor) (*Engine, error) {
	if err := store.Recover(ctx); err != nil {
		return nil, err
	}
	life, cancel := context.WithCancel(ctx)
	return &Engine{store: store, executor: executor, lifetime: life, cancel: cancel, running: map[string]context.CancelFunc{}, changed: make(chan struct{})}, nil
}
func (e *Engine) Delegate(ctx context.Context, scope Scope, request Request, profiles []Profile, defaults Selection) (Task, error) {
	c, err := Resolve(scope, request, profiles, defaults)
	if err != nil {
		return Task{}, err
	}
	now := time.Now().UTC()
	if !scope.Deadline.After(now) {
		return Task{}, ErrBudget
	}
	timeout := 30 * time.Minute
	if request.TimeoutSeconds > 0 {
		timeout = time.Duration(request.TimeoutSeconds) * time.Second
	}
	deadline := now.Add(timeout)
	if scope.Deadline.Before(deadline) {
		deadline = scope.Deadline
	}
	var id [16]byte
	if _, err = rand.Read(id[:]); err != nil {
		return Task{}, err
	}
	task := Task{ID: hex.EncodeToString(id[:]), Revision: 1, Scope: scope, Hash: RequestHash(scope, c), State: Queued, Configuration: c, CreatedAt: now, UpdatedAt: now, Deadline: deadline}
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.fault != nil {
		return Task{}, e.fault
	}
	if e.closed || e.lifetime.Err() != nil {
		return Task{}, errors.New("orchestration is closed")
	}
	task, created, err := e.store.Create(ctx, task, 4, 32)
	if err != nil || !created {
		return task, err
	}
	runctx, cancel := context.WithDeadline(e.lifetime, task.Deadline)
	e.running[task.ID] = cancel
	e.wg.Add(1)
	go e.run(runctx, task)
	e.notify()
	return task, nil
}
func (e *Engine) Status(ctx context.Context, owner, id string) (Task, error) {
	return e.store.Get(ctx, owner, id)
}
func (e *Engine) notify() { close(e.changed); e.changed = make(chan struct{}) }
func (e *Engine) change(ctx context.Context, t Task) error {
	t.Revision++
	t.UpdatedAt = time.Now().UTC()
	if err := e.store.Save(ctx, t); err != nil {
		return err
	}
	e.notify()
	return nil
}
func (e *Engine) run(ctx context.Context, task Task) {
	defer e.wg.Done()
	var result Result
	e.mu.Lock()
	current, err := e.store.Get(ctx, task.Scope.Owner, task.ID)
	if err == nil && current.State == Queued && ctx.Err() == nil {
		current.State = Configuring
		err = e.change(ctx, current)
	}
	e.mu.Unlock()
	if err == nil && ctx.Err() == nil && current.State == Configuring {
		result = e.executor.Execute(ctx, current, func(p Preparation) error {
			e.mu.Lock()
			defer e.mu.Unlock()
			if err := ctx.Err(); err != nil {
				return err
			}
			latest, err := e.store.Get(ctx, task.Scope.Owner, task.ID)
			if err != nil {
				return err
			}
			if latest.State != Configuring {
				return ErrConflict
			}
			if latest.InputCommit != "" && p.BaseCommit != latest.InputCommit {
				return errors.New("executor did not use the frozen workflow commit")
			}
			if p.SessionID == "" || p.Workspace == "" || p.BaseCommit == "" {
				return errors.New("incomplete execution preparation")
			}
			if latest.SessionID != "" && (latest.SessionID != p.SessionID || latest.Workspace != p.Workspace || latest.BaseCommit != p.BaseCommit) {
				return ErrConflict
			}
			latest.SessionID = p.SessionID
			latest.Workspace = p.Workspace
			latest.BaseCommit = p.BaseCommit
			if p.CheckApproval != nil {
				if err := ValidateCheckApproval(latest, p.Workspace, p.CheckApproval); err != nil {
					return err
				}
				latest.CheckApproval = p.CheckApproval
				latest.State = Running
			} else if p.Effective != nil {
				if latest.Role == "verify" {
					return errors.New("project checks require human approval, not model confirmation")
				}
				latest.Configuration.Effective = p.Effective
				latest.Configuration.Confirmed = true
				latest.State = Running
			}
			return e.change(ctx, latest)
		})
	} else {
		result.Error = "delegation cancelled before launch"
		result.Stopped = true
	}
	if err != nil {
		result.Error = err.Error()
		result.Stopped = true
	}
	// Persistence after a deadline uses a bounded cleanup context, not the
	// cancelled execution context. A failed write leaves a recoverable intent.
	finishCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	e.mu.Lock()
	defer e.mu.Unlock()
	latest, getErr := e.store.Get(finishCtx, task.Scope.Owner, task.ID)
	if getErr == nil {
		latest.Output = bounded(result.Output, 64<<10)
		latest.Stopped = result.Stopped
		if result.Error == "" && result.Stopped && ctx.Err() == nil && latest.State == Running {
			if latest.Role == "implement" {
				if err := ValidateArtifact(latest, result.Artifact); err != nil {
					result.Error = err.Error()
				} else {
					latest.Artifact = result.Artifact
				}
			}
			if latest.InputArtifact != nil {
				if err := ValidateVerification(latest.InputArtifact, result.Verification); err != nil {
					result.Error = err.Error()
				}
			}
			if result.Error == "" && latest.Role == "verify" {
				if err := ValidateCheckResult(latest, result.CheckResult); err != nil {
					result.Error = err.Error()
				}
			}
			if result.Error == "" && latest.Role == "review" && latest.InputArtifact != nil {
				var reviewErr error
				latest.Review, reviewErr = ParseReview(result.Output, latest.InputArtifact)
				if reviewErr != nil {
					result.Error = reviewErr.Error()
				}
			}
		}
		latest.Verification = result.Verification
		latest.CheckResult = result.CheckResult
		latest.Error = bounded(result.Error, 4096)
		switch {
		case !result.Stopped:
			latest.State = Unknown
			if latest.Error == "" {
				latest.Error = "owned execution stop could not be confirmed"
			}
		case ctx.Err() != nil || latest.State == Stopping:
			latest.State = Cancelled
			if latest.Error == "" {
				latest.Error = "delegation cancelled"
			}
		case result.Error != "":
			latest.State = Failed
		case latest.State != Running:
			latest.State = Failed
			latest.Error = "executor returned without durable configuration confirmation"
		default:
			latest.State = Completed
		}
		getErr = e.change(finishCtx, latest)
	}
	if getErr != nil {
		e.fault = fmt.Errorf("delegation persistence failed; no new dispatch is allowed: %w", getErr)
		e.cancel()
	}
	if cancel := e.running[task.ID]; cancel != nil {
		cancel()
	}
	delete(e.running, task.ID)
	e.notify()
}
func (e *Engine) Cancel(ctx context.Context, owner, id string) (Task, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	task, err := e.store.Get(ctx, owner, id)
	if err != nil {
		return task, err
	}
	if task.State.Terminal() || task.State == Stopping {
		return task, nil
	}
	if task.State == Pending {
		task.State, task.Stopped = Cancelled, true
		if err = e.change(ctx, task); err != nil {
			return Task{}, err
		}
		return e.store.Get(ctx, owner, id)
	}
	task.State = Stopping
	if err = e.change(ctx, task); err != nil {
		return Task{}, err
	}
	if cancel := e.running[id]; cancel != nil {
		cancel()
	}
	return e.store.Get(ctx, owner, id)
}

// Wait cancellation only abandons this read; use Cancel to stop work.
func (e *Engine) Wait(ctx context.Context, owner, id string) (Task, error) {
	for {
		e.mu.Lock()
		changed := e.changed
		task, err := e.store.Get(ctx, owner, id)
		fault := e.fault
		e.mu.Unlock()
		if err != nil || task.State.Terminal() {
			return task, err
		}
		if fault != nil {
			return task, fault
		}
		select {
		case <-ctx.Done():
			return task, ctx.Err()
		case <-changed:
		}
	}
}
func (e *Engine) Close(ctx context.Context) error {
	e.mu.Lock()
	e.closed = true
	e.cancel()
	e.notify()
	e.mu.Unlock()
	done := make(chan struct{})
	go func() { e.wg.Wait(); close(done) }()
	select {
	case <-done:
		return e.store.Close()
	case <-ctx.Done():
		go func() { <-done; _ = e.store.Close() }()
		return fmt.Errorf("delegation cleanup: %w", ctx.Err())
	}
}
func bounded(s string, n int) string {
	if len(s) <= n {
		return s
	}
	s = s[:n]
	for !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s + "\n[output truncated]"
}
