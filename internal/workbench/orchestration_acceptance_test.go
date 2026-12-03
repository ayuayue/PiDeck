//go:build !js && !android && !ios

package workbench

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/orchestration"
)

func acceptanceGitFixture(t *testing.T) (candidateFixture, orchestration.WorkflowStatus) {
	t.Helper()
	f := newCandidateFixture(t)
	candidateWrite(t, f.tree, "source.txt", "reviewed candidate\n")
	a, err := captureDelegationCandidate(f.ctx, f.data, f.task, f.tree, f.base)
	if err != nil {
		t.Fatal(err)
	}
	scope := f.task.Scope
	scope.Owner = "parent"
	scope.Grant = "turn"
	run := orchestration.Workflow{ID: strings.Repeat("a", 32), Revision: 1, Scope: scope, Template: "implement_review", BaseCommit: f.base, State: orchestration.Completed}
	writer := f.task
	writer.Scope = scope
	writer.WorkflowID = run.ID
	writer.State = orchestration.Completed
	writer.Stopped = true
	writer.Artifact = a
	tasks := []orchestration.Task{writer}
	for i, role := range []string{"review", "summary"} {
		task := orchestration.Task{ID: strings.Repeat(string(rune('2'+i)), 32), Scope: scope, WorkflowID: run.ID, Role: role, State: orchestration.Completed, Stopped: true, InputArtifact: a, InputCommit: a.Commit, Verification: &orchestration.Verification{Check: orchestration.CandidateCheck, DefinitionHash: orchestration.CandidateCheckHash(), ArtifactID: a.ID, Commit: a.Commit, Tree: a.OutputTree, Passed: true}}
		if role == "review" {
			task.Review = &orchestration.ReviewResult{SchemaVersion: "review.v1", ArtifactID: a.ID, Commit: a.Commit, Tree: a.OutputTree, Summary: "Inspected source.txt", Verdict: "approve", Findings: []orchestration.ReviewFinding{}}
		}
		tasks = append(tasks, task)
	}
	for _, task := range tasks {
		run.Nodes = append(run.Nodes, orchestration.WorkflowNode{ID: task.Role, TaskID: task.ID})
	}
	return f, orchestration.WorkflowStatus{Run: run, Tasks: tasks}
}
func testAcceptanceIntent(s orchestration.WorkflowStatus, p orchestration.AcceptanceProposal) orchestration.Acceptance {
	return orchestration.Acceptance{SchemaVersion: "acceptance.v1", RequestID: "stable", Proposal: p, BindingHash: orchestration.AcceptanceHash(s.Run.Scope.Owner, s.Run.ID, s.Run.Scope.Project, "stable", p), State: "outcome_unknown", ApprovedBy: s.Run.Scope.Owner, ApprovedAt: time.Now()}
}

func TestAcceptanceCreatesOnlyNewBranchAndRechecksInputs(t *testing.T) {
	for _, scenario := range []string{"pass", "dirty", "staged", "untracked", "head", "branch", "existing_target", "retained_candidate", "wrong_tree", "wrong_paths", "diff_limit", "bad_approval", "cancelled"} {
		t.Run(scenario, func(t *testing.T) {
			f, s := acceptanceGitFixture(t)
			p, diff, err := prepareAcceptance(f.ctx, s)
			if err != nil || !strings.Contains(diff, "+reviewed candidate") {
				t.Fatalf("proposal: %s %v", diff, err)
			}
			intent := testAcceptanceIntent(s, p)
			indexPath := candidateTestGit(t, f.repo, "rev-parse", "--git-path", "index")
			if !filepath.IsAbs(indexPath) {
				indexPath = filepath.Join(f.repo, indexPath)
			}
			indexBefore, err := os.ReadFile(indexPath)
			if err != nil {
				t.Fatal(err)
			}
			switch scenario {
			case "dirty":
				candidateWrite(t, f.repo, "source.txt", "user change\n")
			case "staged":
				candidateWrite(t, f.repo, "source.txt", "user staged\n")
				candidateTestGit(t, f.repo, "add", "source.txt")
			case "untracked":
				candidateWrite(t, f.repo, "user.txt", "untracked\n")
			case "head":
				candidateTestGit(t, f.repo, "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "advanced")
			case "branch":
				candidateTestGit(t, f.repo, "checkout", "-b", "different")
			case "existing_target":
				candidateTestGit(t, f.repo, "update-ref", p.TargetRef, f.base)
			case "retained_candidate":
				candidateTestGit(t, f.repo, "update-ref", "refs/pideck/orchestration/"+f.task.ID, f.base)
			case "wrong_tree":
				s.Tasks[0].Artifact.OutputTree = strings.Repeat("f", 40)
			case "wrong_paths":
				s.Tasks[0].Artifact.Paths = []string{"delete.txt"}
			case "diff_limit":
				candidateTestGit(t, f.repo, "update-ref", "-d", "refs/pideck/orchestration/"+f.task.ID)
				candidateWrite(t, f.tree, "source.txt", strings.Repeat("large review line\n", 5000))
				a, err := captureDelegationCandidate(f.ctx, f.data, f.task, f.tree, f.base)
				if err != nil {
					t.Fatal(err)
				}
				s.Tasks[0].Artifact = a
				for i := 1; i < len(s.Tasks); i++ {
					s.Tasks[i].InputArtifact = a
					s.Tasks[i].Verification.Commit = a.Commit
					s.Tasks[i].Verification.Tree = a.OutputTree
					if s.Tasks[i].Review != nil {
						s.Tasks[i].Review.Commit = a.Commit
						s.Tasks[i].Review.Tree = a.OutputTree
					}
				}
			case "bad_approval":
				intent.BindingHash = strings.Repeat("0", 64)
			}
			if scenario == "cancelled" {
				ctx, cancel := context.WithCancel(f.ctx)
				cancel()
				err = publishAcceptance(ctx, s, intent)
			} else {
				err = publishAcceptance(f.ctx, s, intent)
			}
			if scenario != "pass" {
				if err == nil {
					t.Fatal("published after authorization inputs changed")
				}
				target := candidateTestGit(t, f.repo, "for-each-ref", "--format=%(objectname)", p.TargetRef)
				if (scenario == "existing_target" && target != f.base) || (scenario != "existing_target" && target != "") {
					t.Fatal("failed publication mutated target")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if candidateTestGit(t, f.repo, "rev-parse", p.TargetRef) != p.Artifact.Commit || candidateTestGit(t, f.repo, "rev-parse", "HEAD") != f.base {
				t.Fatal("wrong ref was updated")
			}
			indexAfter, err := os.ReadFile(indexPath)
			if err != nil || string(indexAfter) != string(indexBefore) {
				t.Fatal("publication modified index")
			}
			original, err := os.ReadFile(filepath.Join(f.repo, "source.txt"))
			if err != nil || string(original) != "original\n" {
				t.Fatal("publication modified checkout")
			}
			if err := publishAcceptance(f.ctx, s, intent); err == nil {
				t.Fatal("existing target overwritten")
			}
		})
	}
}
