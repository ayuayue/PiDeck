//go:build !js && !android && !ios

package orchestration

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testProjectCheck() ProjectCheck {
	return ProjectCheck{ID: "targeted", Argv: []string{os.Args[0], "--target=unit"}, Target: "local", Scope: []string{"src"}, TimeoutSeconds: 30, OutputLimit: 8192}
}

func TestProjectCheckRegistryStrictValidation(t *testing.T) {
	valid := testProjectCheck()
	for _, tc := range []struct {
		name string
		edit func(*ProjectCheck)
	}{
		{"id", func(c *ProjectCheck) { c.ID = "bad id" }},
		{"executable", func(c *ProjectCheck) { c.Argv[0] = "relative" }},
		{"nul", func(c *ProjectCheck) { c.Argv[1] = "a\x00b" }},
		{"args_count", func(c *ProjectCheck) { c.Argv = append(c.Argv, make([]string, 32)...) }},
		{"args_length", func(c *ProjectCheck) { c.Argv[1] = strings.Repeat("a", 4097) }},
		{"remote", func(c *ProjectCheck) { c.Target = "ssh" }},
		{"timeout", func(c *ProjectCheck) { c.TimeoutSeconds = 601 }},
		{"output", func(c *ProjectCheck) { c.OutputLimit = 65537 }},
		{"scope", func(c *ProjectCheck) { c.Scope = []string{"../outside"} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := valid
			c.Argv = append([]string(nil), valid.Argv...)
			tc.edit(&c)
			if c.Validate() == nil {
				t.Fatalf("accepted invalid definition: %+v", c)
			}
		})
	}
	registry := CheckRegistry{SchemaVersion: "project_checks.v1", Projects: []ProjectChecks{{Project: filepath.Clean(t.TempDir()), Checks: []ProjectCheck{valid}}}}
	raw, _ := json.Marshal(registry)
	if _, err := ParseCheckRegistry(raw); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{`null`, `{}`, `{"schemaVersion":"future","projects":[]}`, string(raw) + " {}", strings.Replace(string(raw), `"id":"targeted"`, `"extra":true,"id":"targeted"`, 1), strings.Repeat(" ", 256<<10+1)} {
		if _, err := ParseCheckRegistry([]byte(bad)); err == nil {
			t.Fatal("accepted malformed/unsupported registry")
		}
	}
	registry.Projects[0].Checks = append(registry.Projects[0].Checks, valid)
	raw, _ = json.Marshal(registry)
	if _, err := ParseCheckRegistry(raw); err == nil {
		t.Fatal("accepted duplicate ID")
	}
}

func TestProjectCheckWorkflowFreezesDefinitionsAndOrdersGate(t *testing.T) {
	check := testProjectCheck()
	scope := Scope{Owner: "p", Grant: "g", Project: "repo", Deadline: time.Now().Add(time.Hour)}
	agent := AgentSpec{Selection: Selection{Backend: "pi", Provider: "p", Model: "m"}}
	req := WorkflowRequest{RequestID: "r", Template: "implement_review", Prompt: "fix", Implementation: &agent, CodePaths: []string{"src"}, CheckIDs: []string{check.ID}, Reviewers: []AgentSpec{agent}, Summary: agent}
	base := strings.Repeat("a", 40)
	run, tasks, err := buildWorkflow(scope, req, nil, Selection{}, base, check)
	if err != nil {
		t.Fatal(err)
	}
	if len(tasks) != 4 || tasks[1].Role != "verify" || tasks[1].Check == nil || strings.Join(run.Nodes[2].DependsOn, ",") != "implement,verify-1" || len(run.Nodes[3].DependsOn) != 3 {
		t.Fatalf("missing check gate: %+v %+v", run, tasks)
	}
	check.Argv[1] = "edited"
	check.Scope[0] = "edited"
	if tasks[1].Check.Argv[1] != "--target=unit" || tasks[1].Check.Scope[0] != "src" {
		t.Fatal("admitted definition changed with registry")
	}
	changed, _, err := buildWorkflow(scope, req, nil, Selection{}, base, check)
	if err != nil || changed.Hash == run.Hash {
		t.Fatal("different definition did not change idempotency hash")
	}
	second := check
	second.ID = "second"
	req.CheckIDs = []string{check.ID, second.ID}
	multi, reserved, err := buildWorkflow(scope, req, nil, Selection{}, base, check, second)
	if err != nil || len(multi.Nodes) != 5 {
		t.Fatalf("multiple checks not reserved: %+v %v", multi, err)
	}
	seen := make(map[string]bool)
	for _, task := range reserved {
		id := task.Configuration.Requested.RequestID
		if id == "" || seen[id] {
			t.Fatal("workflow steps need distinct durable request IDs")
		}
		seen[id] = true
	}
	for _, ids := range [][]string{{"unknown"}, {check.ID, check.ID}, {check.ID, check.ID, check.ID, check.ID, check.ID}} {
		req.CheckIDs = ids
		if _, _, err := buildWorkflow(scope, req, nil, Selection{}, base, check); err == nil {
			t.Fatal("accepted invalid check selection")
		}
	}
	req.Template, req.Implementation, req.CodePaths, req.CheckIDs = "parallel_review", nil, nil, []string{check.ID}
	if _, _, err := buildWorkflow(scope, req, nil, Selection{}, base, check); err == nil {
		t.Fatal("report workflow accepted project execution")
	}
}

func TestProjectCheckEvidenceRequiresCurrentApprovalAndCandidate(t *testing.T) {
	check := testProjectCheck()
	task := Task{ID: "task", Role: "verify", Check: &check, Workspace: t.TempDir(), Scope: Scope{Project: "project"}, InputArtifact: &CodeArtifact{ID: "artifact", Commit: strings.Repeat("a", 40), OutputTree: strings.Repeat("b", 40)}}
	task.CheckApproval = &CheckApproval{EnvHash: strings.Repeat("c", 64), ApprovedAt: time.Now()}
	task.CheckApproval.BindingHash = CheckApprovalHash(task, task.Workspace, task.CheckApproval.EnvHash)
	r := CheckResult{CheckID: check.ID, DefinitionHash: check.Hash(), ArtifactID: task.InputArtifact.ID, Commit: task.InputArtifact.Commit, Tree: task.InputArtifact.OutputTree, ApprovalHash: task.CheckApproval.BindingHash, StartedAt: time.Now(), FinishedAt: time.Now(), Passed: true}
	if err := ValidateCheckResult(task, &r); err != nil {
		t.Fatal(err)
	}
	for _, edit := range []func(*CheckResult){
		func(r *CheckResult) { r.Tree = "other" }, func(r *CheckResult) { r.DefinitionHash = "other" }, func(r *CheckResult) { r.ApprovalHash = "other" }, func(r *CheckResult) { r.Truncated = true }, func(r *CheckResult) { r.ExitCode = 1 }, func(r *CheckResult) { r.Cancelled = true }, func(r *CheckResult) { r.TimedOut = true }, func(r *CheckResult) { r.StartedAt = time.Time{} },
	} {
		bad := r
		edit(&bad)
		if ValidateCheckResult(task, &bad) == nil {
			t.Fatal("invalid evidence passed")
		}
	}
	task.InputArtifact.OutputTree = strings.Repeat("d", 40)
	if ValidateCheckResult(task, &r) == nil {
		t.Fatal("approval reused for a different candidate")
	}
}
