//go:build !js && !android && !ios

package orchstore

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"example.com/pideck/internal/orchestration"
)

type acceptanceFailingStore struct {
	*Store
	fail atomic.Bool
}

func (s *acceptanceFailingStore) SaveWorkflow(ctx context.Context, run orchestration.Workflow) error {
	if run.Acceptance != nil && s.fail.Load() {
		return errors.New("injected acceptance persistence failure")
	}
	return s.Store.SaveWorkflow(ctx, run)
}

func TestAcceptanceIntentIsDurableUniqueAndNeverReplayed(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "state.sqlite")
	s, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	barrier := &acceptanceFailingStore{Store: s}
	e, err := orchestration.New(ctx, barrier, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		if err := checkpoint(workflowPreparation(task)); err != nil {
			return orchestration.Result{Stopped: true, Error: err.Error()}
		}
		r := orchestration.Result{Stopped: true, Output: "summary"}
		if task.Role == "implement" {
			r.Artifact = &orchestration.CodeArtifact{ID: task.ID, TaskID: task.ID, InputCommit: task.InputCommit, InputTree: strings.Repeat("a", 40), Commit: strings.Repeat("b", 40), OutputTree: strings.Repeat("c", 40), Paths: []string{"src/code.go"}, CandidateOnly: true, StopEvidence: "root_process_exit"}
			return r
		}
		a := task.InputArtifact
		r.Verification = &orchestration.Verification{Check: orchestration.CandidateCheck, DefinitionHash: orchestration.CandidateCheckHash(), ArtifactID: a.ID, Commit: a.Commit, Tree: a.OutputTree, Passed: true}
		if task.Role == "review" {
			raw, _ := json.Marshal(orchestration.ReviewResult{SchemaVersion: "review.v1", ArtifactID: a.ID, Commit: a.Commit, Tree: a.OutputTree, Summary: "Inspected", Verdict: "approve", Findings: []orchestration.ReviewFinding{}})
			r.Output = string(raw)
		}
		return r
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { closeEngine(t, e) }()
	request := workflowRequest("accept", "implement_review", 1)
	request.Implementation = &request.Reviewers[0]
	request.CodePaths = []string{"src"}
	started, err := e.StartWorkflow(ctx, testScope(), request, nil, orchestration.Selection{}, workflowBase)
	if err != nil {
		t.Fatal(err)
	}
	final := awaitWorkflow(t, e, started.Run.ID)
	p := orchestration.AcceptanceProposal{Artifact: *final.Tasks[0].Artifact, TargetRef: orchestration.AcceptanceRef(final.Run.ID), HeadRef: "refs/heads/main", HeadCommit: workflowBase, DiffHash: strings.Repeat("d", 64)}
	for _, tc := range []struct {
		name, owner, request string
		revision             int64
		edit                 func(*orchestration.AcceptanceProposal)
	}{
		{"owner", "other", "a", final.Run.Revision, nil},
		{"empty", "parent", "", final.Run.Revision, nil},
		{"stale", "parent", "a", final.Run.Revision - 1, nil},
		{"target", "parent", "a", final.Run.Revision, func(p *orchestration.AcceptanceProposal) { p.TargetRef = "refs/heads/main" }},
		{"candidate", "parent", "a", final.Run.Revision, func(p *orchestration.AcceptanceProposal) { p.Artifact.Commit = strings.Repeat("e", 40) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q := p
			if tc.edit != nil {
				tc.edit(&q)
			}
			if _, created, err := e.BeginAcceptance(ctx, tc.owner, final.Run.ID, tc.request, tc.revision, q); err == nil || created {
				t.Fatal("invalid intent persisted")
			}
		})
	}
	barrier.fail.Store(true)
	if _, created, err := e.BeginAcceptance(ctx, "parent", final.Run.ID, "stable", final.Run.Revision, p); err == nil || created {
		t.Fatal("failed persistence granted publication")
	}
	before, err := s.GetWorkflow(ctx, "parent", final.Run.ID)
	if err != nil || before.Acceptance != nil {
		t.Fatal("failed persistence exposed an intent")
	}
	barrier.fail.Store(false)
	type result struct {
		intent  orchestration.Acceptance
		created bool
		err     error
	}
	out := make(chan result, 2)
	var wg sync.WaitGroup
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			a, c, err := e.BeginAcceptance(ctx, "parent", final.Run.ID, "stable", final.Run.Revision, p)
			out <- result{a, c, err}
		}()
	}
	wg.Wait()
	close(out)
	creators := 0
	var intent orchestration.Acceptance
	for r := range out {
		if r.err != nil {
			t.Fatal(r.err)
		}
		if r.created {
			creators++
		}
		intent = r.intent
	}
	if creators != 1 || intent.State != "outcome_unknown" || intent.ApprovedAt.IsZero() || intent.ApprovedBy != "parent" {
		t.Fatalf("publication barrier: %d %+v", creators, intent)
	}
	durable, err := s.GetWorkflow(ctx, "parent", final.Run.ID)
	if err != nil || durable.Acceptance == nil || durable.Acceptance.BindingHash != intent.BindingHash {
		t.Fatal("missing durable pre-Git intent")
	}
	closeEngine(t, e)
	s, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	e, err = orchestration.New(ctx, s, testExecutor(func(context.Context, orchestration.Task, func(orchestration.Preparation) error) orchestration.Result {
		t.Error("replayed completed workflow after unknown publication")
		return orchestration.Result{}
	}))
	if err != nil {
		t.Fatal(err)
	}
	cancelled, err := e.CancelWorkflow(ctx, "parent", final.Run.ID)
	if err != nil || cancelled.Run.Acceptance == nil || cancelled.Run.Acceptance.State != "outcome_unknown" {
		t.Fatal("terminal recovery/cancel lost intent")
	}
	if _, created, err := e.BeginAcceptance(ctx, "parent", final.Run.ID, "stable", final.Run.Revision, p); err != nil || created {
		t.Fatal("retry replayed side effect")
	}
	if _, _, err := e.BeginAcceptance(ctx, "parent", final.Run.ID, "other", final.Run.Revision, p); !errors.Is(err, orchestration.ErrConflict) {
		t.Fatal("different request did not conflict")
	}
	if _, err := e.FinishAcceptance(ctx, "parent", final.Run.ID, "wrong"); !errors.Is(err, orchestration.ErrConflict) {
		t.Fatal("wrong receipt accepted")
	}
	receipt, err := e.FinishAcceptance(ctx, "parent", final.Run.ID, intent.BindingHash)
	if err != nil || receipt.State != "published" || receipt.PublishedAt.IsZero() {
		t.Fatalf("receipt: %+v %v", receipt, err)
	}
	again, err := e.FinishAcceptance(ctx, "parent", final.Run.ID, intent.BindingHash)
	if err != nil || !again.PublishedAt.Equal(receipt.PublishedAt) {
		t.Fatal("receipt is not idempotent")
	}
	closeEngine(t, e)
	s, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := orchestration.New(ctx, s, testExecutor(func(context.Context, orchestration.Task, func(orchestration.Preparation) error) orchestration.Result {
		t.Error("replayed completed workflow")
		return orchestration.Result{}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, reopened)
	after, err := reopened.WorkflowStatus(ctx, "parent", final.Run.ID)
	if err != nil || after.Run.Acceptance.State != "published" || after.Run.Acceptance.BindingHash != receipt.BindingHash {
		t.Fatal("restart lost receipt")
	}
}
