//go:build !js && !android && !ios

package orchstore

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/orchestration"
)

func TestWorkflowProjectCheckGateAndDurableEvidence(t *testing.T) {
	for _, scenario := range []string{"pass", "fail", "wrong_tree", "missing_result", "denied", "no_approval", "unknown"} {
		t.Run(scenario, func(t *testing.T) {
			s := testStore(t)
			e, err := orchestration.New(context.Background(), s, testExecutor(func(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) orchestration.Result {
				p := workflowPreparation(task)
				if task.Role == "verify" {
					p.Effective = nil
					if err := checkpoint(p); err != nil {
						return orchestration.Result{Error: err.Error(), Stopped: true}
					}
					if scenario == "denied" {
						return orchestration.Result{Error: "approval denied", Stopped: true}
					}
					if scenario == "no_approval" {
						p.Effective = &orchestration.Selection{}
					} else {
						p.CheckApproval = &orchestration.CheckApproval{EnvHash: strings.Repeat("d", 64), ApprovedAt: time.Now().UTC()}
						p.CheckApproval.BindingHash = orchestration.CheckApprovalHash(task, p.Workspace, p.CheckApproval.EnvHash)
					}
				}
				if err := checkpoint(p); err != nil {
					return orchestration.Result{Error: err.Error(), Stopped: true}
				}
				result := orchestration.Result{Stopped: true, Output: "report"}
				if task.Role == "implement" {
					result.Artifact = &orchestration.CodeArtifact{ID: task.ID, TaskID: task.ID, InputCommit: task.InputCommit, InputTree: strings.Repeat("a", 40), Commit: strings.Repeat("b", 40), OutputTree: strings.Repeat("c", 40), Paths: []string{"src/code.go"}, CandidateOnly: true, StopEvidence: "root_process_exit"}
					return result
				}
				a := task.InputArtifact
				result.Verification = &orchestration.Verification{Check: orchestration.CandidateCheck, DefinitionHash: orchestration.CandidateCheckHash(), ArtifactID: a.ID, Commit: a.Commit, Tree: a.OutputTree, Passed: true}
				if task.Role == "verify" {
					result.CheckResult = &orchestration.CheckResult{CheckID: task.Check.ID, DefinitionHash: task.Check.Hash(), ArtifactID: a.ID, Commit: a.Commit, Tree: a.OutputTree, ApprovalHash: p.CheckApproval.BindingHash, StartedAt: time.Now(), FinishedAt: time.Now(), Passed: true}
					switch scenario {
					case "fail":
						result.CheckResult.Passed, result.CheckResult.ExitCode = false, 1
					case "wrong_tree":
						result.CheckResult.Tree = strings.Repeat("e", 40)
					case "missing_result":
						result.CheckResult = nil
					case "unknown":
						result.Stopped = false
					}
				} else if task.Role == "review" {
					raw, _ := json.Marshal(orchestration.ReviewResult{SchemaVersion: "review.v1", ArtifactID: a.ID, Commit: a.Commit, Tree: a.OutputTree, Summary: "Inspected", Verdict: "approve", Findings: []orchestration.ReviewFinding{}})
					result.Output = string(raw)
				}
				return result
			}))
			if err != nil {
				t.Fatal(err)
			}
			defer closeEngine(t, e)
			req := workflowRequest("checks-"+scenario, "implement_review", 1)
			req.Implementation = &req.Reviewers[0]
			req.CodePaths, req.CheckIDs = []string{"src"}, []string{"unit"}
			check := orchestration.ProjectCheck{ID: "unit", Target: "local", Argv: []string{os.Args[0], "original"}, Scope: []string{"src"}, TimeoutSeconds: 30, OutputLimit: 8192}
			status, err := e.StartWorkflow(context.Background(), testScope(), req, nil, orchestration.Selection{}, workflowBase, check)
			if err != nil {
				t.Fatal(err)
			}
			check.Argv[1] = "edited"
			final := awaitWorkflow(t, e, status.Run.ID)
			verify, review, summary := final.Tasks[1], final.Tasks[2], final.Tasks[3]
			if verify.Check.Argv[1] != "original" || verify.Configuration.Confirmed {
				t.Fatal("check configuration mutated or incorrectly claimed model confirmation")
			}
			switch scenario {
			case "pass":
				if final.Run.State != orchestration.Completed || review.State != orchestration.Completed || orchestration.ValidateCheckResult(verify, verify.CheckResult) != nil {
					t.Fatalf("valid check failed: %+v", final)
				}
			case "unknown":
				if final.Run.State != orchestration.Unknown || verify.State != orchestration.Unknown || review.State != orchestration.Blocked || summary.State != orchestration.Blocked {
					t.Fatalf("unknown check unblocked consumers: %+v", final)
				}
			default:
				if final.Run.State != orchestration.Failed || verify.State != orchestration.Failed || review.State != orchestration.Blocked || summary.State != orchestration.Completed {
					t.Fatalf("failed check did not gate review: %+v", final)
				}
			}
			persisted, err := s.Get(context.Background(), "parent", verify.ID)
			if err != nil || persisted.Check == nil || persisted.Check.Hash() != verify.Check.Hash() || (persisted.CheckResult != nil) != (verify.CheckResult != nil) {
				t.Fatalf("lost durable check evidence: %+v %v", persisted, err)
			}
		})
	}
}
