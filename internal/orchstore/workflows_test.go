//go:build !js && !android && !ios

package orchstore

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"example.com/pideck/internal/orchestration"
)

const workflowBase = "0123456789012345678901234567890123456789"

func workflowRequest(id, template string, count int) orchestration.WorkflowRequest {
	agent := orchestration.AgentSpec{Selection: testRequest("unused").Selection}
	return orchestration.WorkflowRequest{RequestID: id, Template: template, Prompt: "review the snapshot", Reviewers: makeAgents(agent, count), Summary: agent}
}
func makeAgents(agent orchestration.AgentSpec, n int) []orchestration.AgentSpec {
	agents := make([]orchestration.AgentSpec, n)
	for i := range agents {
		agents[i] = agent
	}
	return agents
}
func workflowPreparation(task orchestration.Task) orchestration.Preparation {
	p := configuredTask(task)
	p.BaseCommit = task.InputCommit
	return p
}
func awaitWorkflow(t *testing.T, e *orchestration.Engine, id string) orchestration.WorkflowStatus {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	status, err := e.WaitWorkflow(ctx, "parent", id)
	if err != nil {
		t.Fatal(err)
	}
	return status
}
func receiveWorkflowTask(t *testing.T, ch <-chan orchestration.Task) orchestration.Task {
	t.Helper()
	select {
	case task := <-ch:
		return task
	case <-time.After(3 * time.Second):
		t.Fatal("workflow step did not start")
		return orchestration.Task{}
	}
}

func TestWorkflowParallelReservationsAndFrozenProfiles(t *testing.T) {
	s := testStore(t)
	started := make(chan orchestration.Task, 5)
	release := make(chan struct{})
	e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		if err := checkpoint(workflowPreparation(task)); err != nil {
			return orchestration.Result{Error: err.Error(), Stopped: true}
		}
		started <- task
		if strings.Contains(task.Configuration.Requested.RequestID, ":summary") {
			if len(task.Reports) != 2 || task.Reports[0].State != orchestration.Completed || !strings.Contains(orchestration.ExecutionPrompt(task), "Dependency reports") {
				return orchestration.Result{Error: "missing dependency provenance", Stopped: true}
			}
		} else {
			select {
			case <-release:
			case <-ctx.Done():
				return orchestration.Result{Stopped: true}
			}
		}
		return orchestration.Result{Output: "report", Stopped: true}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	request := workflowRequest("parallel", "parallel_review", 2)
	request.Summary = orchestration.AgentSpec{Profile: "deep"}
	profiles := []orchestration.Profile{{ID: "deep", Revision: 1, Project: "repo", Selection: testRequest("").Selection}}
	status, err := e.StartWorkflow(context.Background(), testScope(), request, profiles, orchestration.Selection{}, workflowBase)
	if err != nil {
		t.Fatal(err)
	}
	a, b := receiveWorkflowTask(t, started), receiveWorkflowTask(t, started)
	if a.ID == b.ID || a.InputCommit != workflowBase || b.InputCommit != workflowBase {
		t.Fatal("parallel tasks lost identity or frozen base")
	}
	pending, err := e.Status(context.Background(), "parent", status.Run.Nodes[2].TaskID)
	if err != nil || pending.State != orchestration.Pending {
		t.Fatalf("summary claimed a slot before dependencies: %+v %v", pending, err)
	}
	profiles[0].Selection.Model = "edited"
	again, err := e.StartWorkflow(context.Background(), testScope(), request, profiles, orchestration.Selection{}, strings.Repeat("a", 40))
	if err != nil || again.Run.ID != status.Run.ID {
		t.Fatalf("workflow retry was not idempotent: %v", err)
	}
	request.Prompt = "changed"
	if _, err = e.StartWorkflow(context.Background(), testScope(), request, profiles, orchestration.Selection{}, workflowBase); !errors.Is(err, orchestration.ErrConflict) {
		t.Fatalf("changed retry: %v", err)
	}
	close(release)
	final := awaitWorkflow(t, e, status.Run.ID)
	if final.Run.State != orchestration.Completed || len(final.Tasks) != 3 || final.Tasks[2].Configuration.Resolved.Model != "model" {
		t.Fatalf("wrong final/frozen configuration: %+v", final)
	}
	if _, err = e.WorkflowStatus(context.Background(), "foreign", status.Run.ID); !errors.Is(err, orchestration.ErrNotFound) {
		t.Fatalf("cross-owner workflow read: %v", err)
	}
}

func TestWorkflowFailureBlocksSuccessorsAndSummaryCannotHideFailure(t *testing.T) {
	for _, unknown := range []bool{false, true} {
		t.Run(map[bool]string{false: "known_failure", true: "unknown_stop"}[unknown], func(t *testing.T) {
			s := testStore(t)
			var calls atomic.Int32
			e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
				calls.Add(1)
				if err := checkpoint(workflowPreparation(task)); err != nil {
					return orchestration.Result{Error: err.Error(), Stopped: true}
				}
				if strings.Contains(task.Configuration.Requested.RequestID, ":review-1") {
					return orchestration.Result{Error: "review failed", Stopped: !unknown}
				}
				return orchestration.Result{Output: "failure report", Stopped: true}
			}))
			if err != nil {
				t.Fatal(err)
			}
			defer closeEngine(t, e)
			status, err := e.StartWorkflow(context.Background(), testScope(), workflowRequest("failure", "sequential_review", 2), nil, orchestration.Selection{}, workflowBase)
			if err != nil {
				t.Fatal(err)
			}
			final := awaitWorkflow(t, e, status.Run.ID)
			if final.Tasks[1].State != orchestration.Blocked {
				t.Fatalf("dependent task ran after failure: %+v", final.Tasks[1])
			}
			if unknown {
				if final.Run.State != orchestration.Unknown || final.Tasks[2].State != orchestration.Blocked || calls.Load() != 1 {
					t.Fatalf("unknown stop allowed progress: %+v", final)
				}
			} else if final.Run.State != orchestration.Failed || final.Tasks[2].State != orchestration.Completed || calls.Load() != 2 {
				t.Fatalf("summary hid failure or failed to run: %+v", final)
			}
		})
	}
}

func TestWorkflowCancelStopsActiveAndNeverStartsPending(t *testing.T) {
	s := testStore(t)
	started := make(chan orchestration.Task, 5)
	e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		if err := checkpoint(workflowPreparation(task)); err != nil {
			return orchestration.Result{Error: err.Error(), Stopped: true}
		}
		started <- task
		<-ctx.Done()
		return orchestration.Result{Stopped: true}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	status, err := e.StartWorkflow(context.Background(), testScope(), workflowRequest("cancel", "parallel_review", 4), nil, orchestration.Selection{}, workflowBase)
	if err != nil {
		t.Fatal(err)
	}
	receiveWorkflowTask(t, started)
	receiveWorkflowTask(t, started)
	if _, err = e.CancelWorkflow(context.Background(), "foreign", status.Run.ID); !errors.Is(err, orchestration.ErrNotFound) {
		t.Fatalf("cross-owner cancel: %v", err)
	}
	if _, err = e.CancelWorkflow(context.Background(), "parent", status.Run.ID); err != nil {
		t.Fatal(err)
	}
	final := awaitWorkflow(t, e, status.Run.ID)
	if final.Run.State != orchestration.Cancelled {
		t.Fatalf("cancel: %+v", final)
	}
	for _, task := range final.Tasks {
		if task.State != orchestration.Cancelled || !task.Stopped {
			t.Fatalf("cancelled step: %+v", task)
		}
	}
	select {
	case task := <-started:
		t.Fatalf("queued worker started after cancellation: %s", task.ID)
	default:
	}
}

func TestWorkflowAdmissionRollbackAndSharedBudget(t *testing.T) {
	s := testStore(t)
	e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		return orchestration.Result{Stopped: true}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	for i := 0; i < 30; i++ {
		scope := testScope()
		request := testRequest(strings.Repeat("x", i+1))
		config, err := orchestration.Resolve(scope, request, nil, orchestration.Selection{})
		if err != nil {
			t.Fatal(err)
		}
		task := orchestration.Task{ID: request.RequestID, Revision: 1, Scope: scope, Configuration: config, State: orchestration.Completed, Deadline: scope.Deadline}
		if _, _, err = s.Create(context.Background(), task, 4, 32); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = e.StartWorkflow(context.Background(), testScope(), workflowRequest("over-budget", "parallel_review", 2), nil, orchestration.Selection{}, workflowBase); !errors.Is(err, orchestration.ErrBudget) {
		t.Fatalf("workflow reset budget: %v", err)
	}
	var tasks, runs int
	if err = s.db.QueryRow("SELECT COUNT(*) FROM tasks").Scan(&tasks); err != nil {
		t.Fatal(err)
	}
	if err = s.db.QueryRow("SELECT COUNT(*) FROM workflows").Scan(&runs); err != nil {
		t.Fatal(err)
	}
	if tasks != 30 || runs != 0 {
		t.Fatalf("partial reservation survived rejection: tasks=%d runs=%d", tasks, runs)
	}
}

func TestWorkflowMigrationAndRestartNeverReplay(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.sqlite")
	s, err := Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	profile := orchestration.Profile{ID: "kept", Project: "repo", Selection: testRequest("").Selection}
	if _, err = s.SaveProfile(context.Background(), profile); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	legacy, err := sql.Open("sqlite", filepath.ToSlash(path))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = legacy.Exec("DROP TABLE workflows"); err != nil {
		t.Fatal(err)
	}
	if _, err = legacy.Exec("PRAGMA user_version=1"); err != nil {
		t.Fatal(err)
	}
	legacy.Close()
	s, err = Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if profiles, err := s.Profiles(context.Background(), "repo"); err != nil || len(profiles) != 1 {
		t.Fatalf("migration lost profiles: %v", err)
	}
	started := make(chan orchestration.Task, 1)
	e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		if err := checkpoint(workflowPreparation(task)); err != nil {
			return orchestration.Result{Error: err.Error(), Stopped: true}
		}
		started <- task
		<-ctx.Done()
		return orchestration.Result{Stopped: false}
	}))
	if err != nil {
		t.Fatal(err)
	}
	status, err := e.StartWorkflow(context.Background(), testScope(), workflowRequest("restart", "sequential_review", 2), nil, orchestration.Selection{}, workflowBase)
	if err != nil {
		t.Fatal(err)
	}
	receiveWorkflowTask(t, started)
	closeEngine(t, e)
	s, err = Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	e, err = orchestration.New(context.Background(), s, testExecutor(func(context.Context, orchestration.Task, func(orchestration.Preparation) error) orchestration.Result {
		calls.Add(1)
		return orchestration.Result{Stopped: true}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	final, err := e.WorkflowStatus(context.Background(), "parent", status.Run.ID)
	if err != nil || final.Run.State != orchestration.Unknown || calls.Load() != 0 {
		t.Fatalf("restart replayed workflow: %+v %v", final, err)
	}
}

func TestWorkflowSequentialSuccessUsesCommittedReports(t *testing.T) {
	s := testStore(t)
	var calls atomic.Int32
	e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		index := int(calls.Add(1))
		if err := checkpoint(workflowPreparation(task)); err != nil {
			return orchestration.Result{Error: err.Error(), Stopped: true}
		}
		wantReports := 0
		if index == 2 {
			wantReports = 1
		}
		if index == 3 {
			wantReports = 2
		}
		if len(task.Reports) != wantReports {
			return orchestration.Result{Error: "sequential input missing", Stopped: true}
		}
		for _, report := range task.Reports {
			if report.State != orchestration.Completed || report.Revision < 2 || report.Output != "report" {
				return orchestration.Result{Error: "report preceded durable completion", Stopped: true}
			}
		}
		return orchestration.Result{Output: "report", Stopped: true}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	status, err := e.StartWorkflow(context.Background(), testScope(), workflowRequest("sequential", "sequential_review", 2), nil, orchestration.Selection{}, workflowBase)
	if err != nil {
		t.Fatal(err)
	}
	if final := awaitWorkflow(t, e, status.Run.ID); final.Run.State != orchestration.Completed || calls.Load() != 3 {
		t.Fatalf("sequential workflow failed: %+v", final)
	}
}

type workflowFailingStore struct{ *Store }

func (s workflowFailingStore) Save(ctx context.Context, task orchestration.Task) error {
	if task.State == orchestration.Completed {
		return errors.New("injected completion persistence failure")
	}
	return s.Store.Save(ctx, task)
}

func TestWorkflowPersistenceFailureStopsScheduler(t *testing.T) {
	s := workflowFailingStore{testStore(t)}
	var calls atomic.Int32
	e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		calls.Add(1)
		if err := checkpoint(workflowPreparation(task)); err != nil {
			return orchestration.Result{Error: err.Error(), Stopped: true}
		}
		return orchestration.Result{Stopped: true}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	status, err := e.StartWorkflow(context.Background(), testScope(), workflowRequest("fault", "sequential_review", 2), nil, orchestration.Selection{}, workflowBase)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err = e.WaitWorkflow(ctx, "parent", status.Run.ID); err == nil || !strings.Contains(err.Error(), "persistence") || calls.Load() != 1 {
		t.Fatalf("persistence fault was hidden or released a successor: %v calls=%d", err, calls.Load())
	}
}

func TestWorkflowCrashRecoveryFencesUndispatchedReservations(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.sqlite")
	s, err := Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	now := time.Now().UTC()
	scope := testScope()
	run := orchestration.Workflow{ID: "interrupted", Revision: 1, Scope: scope, RequestID: "interrupted", Hash: "frozen", State: orchestration.Running, CreatedAt: now, UpdatedAt: now, Deadline: scope.Deadline}
	var tasks []orchestration.Task
	for _, id := range []string{"first", "summary"} {
		run.Nodes = append(run.Nodes, orchestration.WorkflowNode{ID: id, TaskID: id})
		tasks = append(tasks, orchestration.Task{ID: id, Revision: 1, Scope: scope, WorkflowID: run.ID, State: orchestration.Pending, Deadline: scope.Deadline, Configuration: orchestration.Configuration{Requested: orchestration.Request{RequestID: id}}})
	}
	if _, _, err = s.CreateWorkflow(context.Background(), run, tasks, 32); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	e, err := orchestration.New(context.Background(), s, testExecutor(func(context.Context, orchestration.Task, func(orchestration.Preparation) error) orchestration.Result {
		calls.Add(1)
		return orchestration.Result{Stopped: true}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	status, err := e.WorkflowStatus(context.Background(), scope.Owner, run.ID)
	if err != nil || status.Run.State != orchestration.Unknown || calls.Load() != 0 {
		t.Fatalf("recovery replayed work: %+v %v", status, err)
	}
	for _, task := range status.Tasks {
		if task.State != orchestration.Unknown {
			t.Fatalf("old reservation regained execution authority: %+v", task)
		}
	}
}

func TestWorkflowMigrationRejectsNewerDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.sqlite")
	s, err := Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec("PRAGMA user_version=4"); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if opened, err := Open(context.Background(), path); err == nil {
		opened.Close()
		t.Fatal("newer orchestration schema was opened by an older reader")
	}
}
