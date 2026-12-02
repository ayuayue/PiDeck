//go:build !js && !android && !ios

package orchstore

import (
	"context"
	"errors"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"example.com/pideck/internal/orchestration"
)

type testExecutor func(context.Context, orchestration.Task, func(orchestration.Preparation) error) orchestration.Result

func (f testExecutor) Execute(ctx context.Context, task orchestration.Task, configured func(orchestration.Preparation) error) orchestration.Result {
	return f(ctx, task, configured)
}
func testScope() orchestration.Scope {
	return orchestration.Scope{Owner: "parent", Grant: "turn", Project: "repo", Deadline: time.Now().Add(time.Hour)}
}
func testRequest(id string) orchestration.Request {
	return orchestration.Request{RequestID: id, Prompt: "review", Selection: orchestration.Selection{Backend: "pi", Provider: "provider", Model: "model"}}
}
func testStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(context.Background(), filepath.Join(t.TempDir(), "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}
func configuredTask(task orchestration.Task) orchestration.Preparation {
	effective := task.Configuration.Resolved
	return orchestration.Preparation{SessionID: "child-" + task.ID, Workspace: "worktree", BaseCommit: "base", Effective: &effective}
}
func waitTask(t *testing.T, e *orchestration.Engine, id string) orchestration.Task {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	task, err := e.Wait(ctx, "parent", id)
	if err != nil {
		t.Fatal(err)
	}
	return task
}
func closeEngine(t *testing.T, e *orchestration.Engine) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := e.Close(ctx); err != nil {
		t.Error(err)
	}
}

func TestDelegationDurableConfirmationAndIdempotency(t *testing.T) {
	s := testStore(t)
	var calls atomic.Int32
	e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		calls.Add(1)
		if err := checkpoint(configuredTask(task)); err != nil {
			return orchestration.Result{Error: err.Error(), Stopped: true}
		}
		saved, err := s.Get(ctx, "parent", task.ID)
		if err != nil || saved.State != orchestration.Running || saved.Configuration.Effective.Model != "model" {
			return orchestration.Result{Error: "prompt barrier was not durable", Stopped: true}
		}
		return orchestration.Result{Output: "review complete", Stopped: true}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	request := testRequest("stable")
	task, err := e.Delegate(context.Background(), testScope(), request, nil, orchestration.Selection{})
	if err != nil {
		t.Fatal(err)
	}
	final := waitTask(t, e, task.ID)
	if final.State != orchestration.Completed || final.Output != "review complete" || !final.Configuration.Confirmed {
		t.Fatalf("wrong final task: %+v", final)
	}
	again, err := e.Delegate(context.Background(), testScope(), request, nil, orchestration.Selection{Backend: "pi", Provider: "different", Model: "default"})
	if err != nil || again.ID != task.ID || calls.Load() != 1 {
		t.Fatalf("duplicate execution: %+v %v calls=%d", again, err, calls.Load())
	}
	request.Prompt = "different"
	if _, err = e.Delegate(context.Background(), testScope(), request, nil, orchestration.Selection{}); !errors.Is(err, orchestration.ErrConflict) {
		t.Fatalf("changed retry did not conflict: %v", err)
	}
	if _, err = e.Status(context.Background(), "another-parent", task.ID); !errors.Is(err, orchestration.ErrNotFound) {
		t.Fatalf("cross-owner access: %v", err)
	}
}
func TestDelegationCancelAndReadTimeout(t *testing.T) {
	s := testStore(t)
	started := make(chan struct{})
	e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		if err := checkpoint(configuredTask(task)); err != nil {
			return orchestration.Result{Error: err.Error(), Stopped: true}
		}
		close(started)
		<-ctx.Done()
		return orchestration.Result{Stopped: true}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	task, err := e.Delegate(context.Background(), testScope(), testRequest("cancel"), nil, orchestration.Selection{})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("worker did not start")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	if _, err = e.Wait(ctx, "parent", task.ID); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("read wait did not time out: %v", err)
	}
	current, err := e.Status(context.Background(), "parent", task.ID)
	if err != nil || current.State != orchestration.Running {
		t.Fatalf("read cancellation stopped work: %+v %v", current, err)
	}
	if _, err = e.Cancel(context.Background(), "parent", task.ID); err != nil {
		t.Fatal(err)
	}
	if final := waitTask(t, e, task.ID); final.State != orchestration.Cancelled || !final.Stopped {
		t.Fatalf("wrong cancel outcome: %+v", final)
	}
}
func TestDelegationUnknownStopIsNotSuccess(t *testing.T) {
	s := testStore(t)
	e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		if err := checkpoint(configuredTask(task)); err != nil {
			t.Error(err)
		}
		return orchestration.Result{Output: "candidate", Stopped: false}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	task, err := e.Delegate(context.Background(), testScope(), testRequest("unknown"), nil, orchestration.Selection{})
	if err != nil {
		t.Fatal(err)
	}
	if final := waitTask(t, e, task.ID); final.State != orchestration.Unknown || final.Stopped {
		t.Fatalf("unconfirmed stop was accepted: %+v", final)
	}
}
func TestStoreOwnershipRecoveryAndProfileRevision(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.sqlite")
	s, err := Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if other, err := Open(context.Background(), path); err == nil {
		other.Close()
		t.Fatal("second host obtained store")
	}
	p, err := s.SaveProfile(context.Background(), orchestration.Profile{ID: "deep", Project: "repo", Selection: orchestration.Selection{Backend: "pi", Provider: "p", Model: "m"}})
	if err != nil || p.Revision != 1 {
		t.Fatalf("save profile: %+v %v", p, err)
	}
	if _, err = s.SaveProfile(context.Background(), orchestration.Profile{ID: "deep", Project: "repo"}); !errors.Is(err, orchestration.ErrConflict) {
		t.Fatalf("stale profile overwrite: %v", err)
	}
	scope := testScope()
	request := testRequest("restart")
	config, err := orchestration.Resolve(scope, request, nil, orchestration.Selection{})
	if err != nil {
		t.Fatal(err)
	}
	task := orchestration.Task{ID: "restart", Revision: 1, Scope: scope, Configuration: config, State: orchestration.Running, Deadline: time.Now().Add(time.Minute)}
	task.Hash = orchestration.RequestHash(scope, config)
	if _, created, err := s.Create(context.Background(), task, 4, 32); err != nil || !created {
		t.Fatalf("create: %v", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err = s.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	restored, err := s.Get(context.Background(), "parent", task.ID)
	if err != nil || restored.State != orchestration.Unknown || restored.Stopped {
		t.Fatalf("restart replayed or accepted work: %+v %v", restored, err)
	}
	profiles, err := s.Profiles(context.Background(), "other-repo")
	if err != nil || len(profiles) != 0 {
		t.Fatalf("profile scope leaked: %v", err)
	}
}
func TestStoreProjectConcurrencyIncludesUnknownTasks(t *testing.T) {
	s := testStore(t)
	for i, state := range []orchestration.State{orchestration.Running, orchestration.Unknown, orchestration.Queued} {
		scope := testScope()
		id := []string{"running", "unknown", "third"}[i]
		config, err := orchestration.Resolve(scope, testRequest(id), nil, orchestration.Selection{})
		if err != nil {
			t.Fatal(err)
		}
		task := orchestration.Task{ID: id, Revision: 1, Scope: scope, Configuration: config, State: state, Deadline: scope.Deadline}
		task.Hash = orchestration.RequestHash(scope, config)
		_, created, err := s.Create(context.Background(), task, 4, 32)
		if i < 2 && (err != nil || !created) {
			t.Fatalf("reservation %d: %v", i, err)
		}
		if i == 2 && !errors.Is(err, orchestration.ErrBudget) {
			t.Fatalf("unknown task did not hold project capacity: %v", err)
		}
	}
}

func TestStoreGrantBudgetDoesNotResetAcrossTasks(t *testing.T) {
	s := testStore(t)
	scope := testScope()
	for i, id := range []string{"one", "two", "three"} {
		config, err := orchestration.Resolve(scope, testRequest(id), nil, orchestration.Selection{})
		if err != nil {
			t.Fatal(err)
		}
		task := orchestration.Task{ID: id, Revision: 1, Scope: scope, Configuration: config, State: orchestration.Completed, Deadline: time.Now().Add(time.Hour)}
		task.Hash = orchestration.RequestHash(scope, config)
		if i > 0 {
			task.Scope.Deadline = task.Scope.Deadline.Add(time.Hour)
			task.Deadline = task.Deadline.Add(time.Hour)
		}
		saved, _, err := s.Create(context.Background(), task, 4, 2)
		if i < 2 {
			if err != nil {
				t.Fatal(err)
			}
			if !saved.Scope.Deadline.Equal(scope.Deadline) {
				t.Fatal("grant deadline was extended")
			}
		} else if !errors.Is(err, orchestration.ErrBudget) {
			t.Fatalf("task budget reset: %v", err)
		}
	}
}
