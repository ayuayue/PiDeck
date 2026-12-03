//go:build !js && !android && !ios

package orchestration

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func acceptanceTestStatus(t *testing.T) WorkflowStatus {
	t.Helper()
	scope := Scope{Owner: "parent", Grant: "turn", Project: "repo", Deadline: time.Now().Add(time.Hour)}
	agent := AgentSpec{Selection: Selection{Backend: "pi", Provider: "provider", Model: "model"}}
	run, tasks, err := buildWorkflow(scope, WorkflowRequest{RequestID: "accept", Template: "implement_review", Prompt: "fix", Implementation: &agent, CodePaths: []string{"src"}, Reviewers: []AgentSpec{agent}, Summary: agent}, nil, Selection{}, strings.Repeat("a", 40))
	if err != nil {
		t.Fatal(err)
	}
	run.State = Completed
	a := &CodeArtifact{ID: tasks[0].ID, TaskID: tasks[0].ID, InputCommit: run.BaseCommit, InputTree: strings.Repeat("b", 40), Commit: strings.Repeat("c", 40), OutputTree: strings.Repeat("d", 40), Paths: []string{"src/code.go"}, CandidateOnly: true, StopEvidence: "root_process_exit"}
	for i := range tasks {
		task := &tasks[i]
		task.State, task.Stopped, task.BaseCommit = Completed, true, run.BaseCommit
		if i == 0 {
			task.Artifact = a
			continue
		}
		task.InputArtifact = a
		task.Verification = &Verification{Check: CandidateCheck, DefinitionHash: CandidateCheckHash(), ArtifactID: a.ID, Commit: a.Commit, Tree: a.OutputTree, Passed: true}
		if task.Role == "review" {
			task.Review = &ReviewResult{SchemaVersion: "review.v1", ArtifactID: a.ID, Commit: a.Commit, Tree: a.OutputTree, Summary: "Inspected", Verdict: "approve", Findings: []ReviewFinding{}}
		}
	}
	return WorkflowStatus{Run: run, Tasks: tasks}
}

func TestAcceptanceRequiresCompleteCandidateBoundEvidence(t *testing.T) {
	original := acceptanceTestStatus(t)
	if _, err := AcceptanceCandidate(original); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		edit func(*WorkflowStatus)
	}{
		{"failed_run", func(s *WorkflowStatus) { s.Run.State = Failed }},
		{"report", func(s *WorkflowStatus) { s.Run.Template = "parallel_review" }},
		{"missing_task", func(s *WorkflowStatus) { s.Tasks = s.Tasks[:2] }},
		{"duplicate_node", func(s *WorkflowStatus) { s.Run.Nodes[1].TaskID = s.Run.Nodes[0].TaskID }},
		{"foreign_task", func(s *WorkflowStatus) { s.Tasks[1].Scope.Owner = "other" }},
		{"foreign_project", func(s *WorkflowStatus) { s.Tasks[1].Scope.Project = "other" }},
		{"unknown_process", func(s *WorkflowStatus) { s.Tasks[1].Stopped = false }},
		{"task_error", func(s *WorkflowStatus) { s.Tasks[1].Error = "provider failed" }},
		{"base", func(s *WorkflowStatus) { s.Run.BaseCommit = strings.Repeat("e", 40) }},
		{"missing_artifact", func(s *WorkflowStatus) { s.Tasks[0].Artifact = nil }},
		{"verification", func(s *WorkflowStatus) { s.Tasks[1].Verification.Tree = strings.Repeat("e", 40) }},
		{"historical_review", func(s *WorkflowStatus) { s.Tasks[1].Review = nil }},
		{"rejection", func(s *WorkflowStatus) { s.Tasks[1].Review.Verdict = "request_changes" }},
		{"blocking", func(s *WorkflowStatus) {
			s.Tasks[1].Review.Findings = []ReviewFinding{{Severity: "blocking", Message: "Bug"}}
		}},
		{"review_tree", func(s *WorkflowStatus) { s.Tasks[1].Review.Tree = strings.Repeat("e", 40) }},
		{"missing_check", func(s *WorkflowStatus) { s.Tasks[1].Role = "verify" }},
		{"role", func(s *WorkflowStatus) { s.Tasks[1].Role = "unrecognized" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw, _ := json.Marshal(original)
			var s WorkflowStatus
			_ = json.Unmarshal(raw, &s)
			tc.edit(&s)
			if _, err := AcceptanceCandidate(s); err == nil {
				t.Fatal("accepted invalid evidence")
			}
		})
	}
	p := AcceptanceProposal{Artifact: *original.Tasks[0].Artifact, TargetRef: AcceptanceRef(original.Run.ID), HeadRef: "refs/heads/main", HeadCommit: original.Run.BaseCommit, DiffHash: strings.Repeat("f", 64)}
	h := AcceptanceHash("parent", original.Run.ID, "repo", "request", p)
	for _, v := range []struct {
		owner, run, project, request string
		proposal                     AcceptanceProposal
	}{
		{"other", original.Run.ID, "repo", "request", p}, {"parent", "other", "repo", "request", p}, {"parent", original.Run.ID, "other", "request", p}, {"parent", original.Run.ID, "repo", "other", p},
	} {
		if AcceptanceHash(v.owner, v.run, v.project, v.request, v.proposal) == h {
			t.Fatal("authorization is not scoped")
		}
	}
	p.DiffHash = strings.Repeat("e", 64)
	if AcceptanceHash("parent", original.Run.ID, "repo", "request", p) == h {
		t.Fatal("diff is not bound")
	}
}
