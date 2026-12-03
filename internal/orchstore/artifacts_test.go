//go:build !js && !android && !ios

package orchstore

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"example.com/pideck/internal/orchestration"
)

func TestWorkflowCodeCandidateProvenanceAndVerification(t *testing.T) {
	for _, scenario := range []string{"valid", "missing_artifact", "wrong_provenance", "wrong_check", "request_changes", "blocking", "invalid_review", "wrong_review_tree", "unknown_review", "review_execution_error"} {
		t.Run(scenario, func(t *testing.T) {
			s := testStore(t)
			var calls atomic.Int32
			e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
				calls.Add(1)
				if err := checkpoint(workflowPreparation(task)); err != nil {
					return orchestration.Result{Error: err.Error(), Stopped: true}
				}
				result := orchestration.Result{Output: "report", Stopped: true}
				if task.Role == "implement" {
					if len(task.CodePaths) != 1 {
						return orchestration.Result{Error: "missing frozen scope", Stopped: true}
					}
					if scenario == "missing_artifact" {
						return result
					}
					result.Artifact = &orchestration.CodeArtifact{ID: task.ID, TaskID: task.ID, InputCommit: task.InputCommit, InputTree: strings.Repeat("a", 40), Commit: strings.Repeat("b", 40), OutputTree: strings.Repeat("c", 40), Paths: []string{"src/code.go"}, CandidateOnly: true, StopEvidence: "root_process_exit"}
					if scenario == "wrong_provenance" {
						result.Artifact.TaskID = "different"
					}
					return result
				}
				if task.InputArtifact == nil || task.InputCommit != strings.Repeat("b", 40) {
					return orchestration.Result{Error: "consumer did not materialize candidate commit", Stopped: true}
				}
				result.Verification = &orchestration.Verification{Check: orchestration.CandidateCheck, DefinitionHash: orchestration.CandidateCheckHash(), ArtifactID: task.InputArtifact.ID, Commit: task.InputArtifact.Commit, Tree: task.InputArtifact.OutputTree, Passed: true}
				if task.Role == "review" {
					review := orchestration.ReviewResult{SchemaVersion: "review.v1", ArtifactID: task.InputArtifact.ID, Commit: task.InputArtifact.Commit, Tree: task.InputArtifact.OutputTree, Summary: "Inspected candidate", Verdict: "approve", Findings: []orchestration.ReviewFinding{}}
					switch scenario {
					case "request_changes":
						review.Verdict = "request_changes"
					case "blocking":
						review.Findings = []orchestration.ReviewFinding{{Severity: "blocking", Message: "Incorrect result", Path: "src/code.go", Line: 1}}
					case "wrong_review_tree":
						review.Tree = strings.Repeat("d", 40)
					case "unknown_review":
						result.Stopped = false
					case "review_execution_error":
						result.Error = "provider failed"
					}
					data, _ := json.Marshal(review)
					result.Output = string(data)
					if scenario == "invalid_review" {
						result.Output = "plain findings"
					}
				}
				if scenario == "wrong_check" && task.Role == "review" {
					result.Verification.Tree = strings.Repeat("d", 40)
				}
				return result
			}))
			if err != nil {
				t.Fatal(err)
			}
			defer closeEngine(t, e)
			request := workflowRequest("code-"+scenario, "implement_review", 2)
			implementation := request.Reviewers[0]
			request.Implementation = &implementation
			request.CodePaths = []string{"src"}
			status, err := e.StartWorkflow(context.Background(), testScope(), request, nil, orchestration.Selection{}, workflowBase)
			if err != nil {
				t.Fatal(err)
			}
			request.CodePaths[0] = "changed-after-admission"
			final := awaitWorkflow(t, e, status.Run.ID)
			if scenario == "valid" {
				if final.Run.State != orchestration.Completed || calls.Load() != 4 {
					t.Fatalf("candidate workflow failed: %+v calls=%d", final, calls.Load())
				}
				for _, task := range final.Tasks {
					if task.Role != "implement" && (task.InputArtifact == nil || task.InputCommit != final.Tasks[0].Artifact.Commit || orchestration.ValidateVerification(task.InputArtifact, task.Verification) != nil) {
						t.Fatal("lost persisted materialization/check binding")
					}
				}
			} else if scenario == "unknown_review" {
				if final.Run.State != orchestration.Unknown || final.Tasks[3].State != orchestration.Blocked || calls.Load() != 3 {
					t.Fatalf("unconfirmed stop did not block summary: %+v", final)
				}
			} else {
				if final.Run.State != orchestration.Failed {
					t.Fatalf("invalid evidence accepted: %+v", final)
				}
				if (scenario == "missing_artifact" || scenario == "wrong_provenance") && calls.Load() != 1 {
					t.Fatal("consumer ran without a candidate")
				}
				if scenario != "missing_artifact" && scenario != "wrong_provenance" {
					if summary := final.Tasks[3]; summary.State != orchestration.Completed || len(summary.Reports) != 3 || summary.Reports[1].State != orchestration.Failed || summary.Reports[1].Error == "" {
						t.Fatalf("summary lost review failure: %+v", summary)
					}
				}
			}
			if final.Tasks[0].Artifact != nil {
				for _, task := range final.Tasks[1:3] {
					wantReview := scenario == "valid" || scenario == "request_changes" || scenario == "blocking"
					persisted, getErr := s.Get(context.Background(), "parent", task.ID)
					if getErr != nil || (persisted.Review != nil) != wantReview {
						t.Fatalf("unexpected durable review: %+v %v", persisted, getErr)
					}
					if wantReview && (persisted.Review.ArtifactID != final.Tasks[0].Artifact.ID || persisted.Review.Tree != final.Tasks[0].Artifact.OutputTree) {
						t.Fatal("review lost candidate binding")
					}
				}
			}
		})
	}
}
func TestWorkflowVersionTwoUpgradePreservesReports(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "state.sqlite")
	s, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	e, err := orchestration.New(ctx, s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
		if err := checkpoint(workflowPreparation(task)); err != nil {
			return orchestration.Result{Error: err.Error(), Stopped: true}
		}
		return orchestration.Result{Output: "legacy report", Stopped: true}
	}))
	if err != nil {
		_ = s.Close()
		t.Fatal(err)
	}
	run, err := e.StartWorkflow(ctx, testScope(), workflowRequest("legacy", "parallel_review", 1), nil, orchestration.Selection{}, workflowBase)
	if err != nil {
		closeEngine(t, e)
		t.Fatal(err)
	}
	completed := awaitWorkflow(t, e, run.Run.ID)
	// Version 2 used the same report rows without candidate metadata.
	if _, err = s.db.Exec("PRAGMA user_version=2"); err != nil {
		closeEngine(t, e)
		t.Fatal(err)
	}
	closeEngine(t, e)
	s, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var version int
	if err = s.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 3 {
		t.Fatalf("version=%d err=%v", version, err)
	}
	kept, err := s.GetWorkflow(ctx, "parent", run.Run.ID)
	if err != nil || kept.State != orchestration.Completed || kept.Revision != completed.Run.Revision {
		t.Fatalf("migration changed report workflow: %+v %v", kept, err)
	}
	for _, old := range completed.Tasks {
		kept, err := s.Get(ctx, "parent", old.ID)
		if err != nil || kept.Output != "legacy report" || kept.Revision != old.Revision {
			t.Fatal("migration changed old task report")
		}
	}
}

func TestWorkflowCodeRequiresExplicitImplementationAndScope(t *testing.T) {
	s := testStore(t)
	e, err := orchestration.New(context.Background(), s, testExecutor(func(context.Context, orchestration.Task, func(orchestration.Preparation) error) orchestration.Result {
		return orchestration.Result{Stopped: true}
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer closeEngine(t, e)
	request := workflowRequest("invalid-code", "implement_review", 1)
	if _, err = e.StartWorkflow(context.Background(), testScope(), request, nil, orchestration.Selection{}, workflowBase); err == nil {
		t.Fatal("missing implementation accepted")
	}
	implementation := request.Reviewers[0]
	request.Implementation = &implementation
	for _, paths := range [][]string{nil, {"../escape"}, {".git/config"}, {"/absolute"}, {"src\\escape"}} {
		request.CodePaths = paths
		if _, err = e.StartWorkflow(context.Background(), testScope(), request, nil, orchestration.Selection{}, workflowBase); err == nil {
			t.Fatalf("invalid code scope accepted: %v", paths)
		}
	}
}
