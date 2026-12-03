//go:build !js && !android && !ios

package workbench

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/orchestration"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// Exercise the real MCP handlers, durable engine, graph bridge and ACP child
// process together. The fake provider is this test binary, never a user agent.
func TestDelegationMCPRunsConfiguredACPWorker(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_FAKE_ACP", "1")
	t.Setenv("PIDECK_FAKE_ACP_UI", "1")
	a, screen, parent, _, _ := orchestrationFixture(t)
	repo := parent.WS
	for _, args := range [][]string{{"init"}, {"config", "user.name", "PiDeck Test"}, {"config", "user.email", "test@example.invalid"}} {
		if out, err := exec.Command("git", append([]string{"-C", repo}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	if err := os.WriteFile(filepath.Join(repo, "source.txt"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"add", "source.txt"}, {"commit", "-m", "base"}} {
		if out, err := exec.Command("git", append([]string{"-C", repo}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	if err := os.MkdirAll(a.acpDir(), 0700); err != nil {
		t.Fatal(err)
	}
	preset, err := json.Marshal(map[string]any{"presets": []acpPreset{{ID: "fake-delegation", Name: "Test ACP", Command: os.Args[0], Args: []string{"-test.run=^TestFakeACPAgent$"}}}})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(a.acpDir(), "delegation-test.json"), preset, 0600); err != nil {
		t.Fatal(err)
	}
	screen.Post(func() { parent.turns.Set([]turn{{ID: "coordinator-turn", Status: chat.Running, Start: time.Now()}}) })
	screen.Settle()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	server := a.orchestrationServer(parent)
	st, ct := mcp.NewInMemoryTransports()
	ss, err := server.Connect(ctx, st, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ss.Close()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	cs, err := client.Connect(ctx, ct, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()
	call := func(name string, args any) *mcp.CallToolResult {
		t.Helper()
		type response struct {
			value *mcp.CallToolResult
			err   error
		}
		done := make(chan response, 1)
		go func() {
			value, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
			done <- response{value, err}
		}()
		var result response
		screen.WaitUntil(8*time.Second, func() bool {
			select {
			case result = <-done:
				return true
			default:
				return false
			}
		})
		if result.err != nil {
			t.Fatal(result.err)
		}
		if result.value == nil || result.value.IsError {
			data, _ := json.Marshal(result.value)
			t.Fatalf("%s: %s", name, data)
		}
		return result.value
	}
	decode := func(result *mcp.CallToolResult) orchestration.Task {
		t.Helper()
		data, err := json.Marshal(result.StructuredContent)
		if err != nil {
			t.Fatal(err)
		}
		var task orchestration.Task
		if err = json.Unmarshal(data, &task); err != nil {
			t.Fatal(err)
		}
		return task
	}
	request := orchestration.Request{RequestID: "review-1", Prompt: "Review source.txt", Selection: orchestration.Selection{Backend: "acp", Instance: "fake-delegation", Model: "opus"}, TimeoutSeconds: 15}
	task := decode(call("orchestration_delegate", request))
	if task.ID == "" {
		t.Fatal("MCP dispatch returned no persistent handle")
	}
	duplicate := decode(call("orchestration_delegate", request))
	if duplicate.ID != task.ID {
		t.Fatal("idempotent dispatch created a second worker")
	}
	var finished orchestration.Task
	screen.WaitUntil(15*time.Second, func() bool {
		screen.Settle()
		e, _, openErr := a.orchestration.open()
		if openErr != nil {
			t.Fatal(openErr)
		}
		finished, err = e.Status(ctx, parent.ID, task.ID)
		return err != nil || finished.State.Terminal()
	})
	if err != nil {
		t.Fatal(err)
	}
	if finished.State != orchestration.Completed || !finished.Stopped || !finished.Configuration.Confirmed || finished.Configuration.Effective.Model != "opus" || !strings.Contains(finished.Output, "hello") {
		t.Fatalf("worker did not complete with confirmed configuration: %+v", finished)
	}
	if finished.Workspace == repo || finished.BaseCommit == "" {
		t.Fatal("worker did not have an isolated frozen worktree")
	}
	if got := decode(call("orchestration_status", delegationID{ID: task.ID})); got.ID != finished.ID || got.State != finished.State {
		t.Fatal("MCP status diverged from durable state")
	}
	if original, err := os.ReadFile(filepath.Join(repo, "source.txt")); err != nil || string(original) != "original" {
		t.Fatal("worker changed the parent checkout")
	}
	// A rejected model must fail before any prompt reaches the child process.
	request.RequestID, request.Selection.Model = "invalid-model", "not-advertised"
	rejected := decode(call("orchestration_delegate", request))
	screen.WaitUntil(10*time.Second, func() bool {
		screen.Settle()
		e, _, _ := a.orchestration.open()
		rejected, err = e.Status(ctx, parent.ID, rejected.ID)
		return err != nil || rejected.State.Terminal()
	})
	if err != nil || rejected.State != orchestration.Failed || rejected.Configuration.Confirmed || rejected.Output != "" {
		t.Fatalf("invalid configuration was not rejected: %+v %v", rejected, err)
	}
	screen.Post(func() {
		if child := a.byID[rejected.SessionID]; child != nil && len(child.turns.GetUntracked()) != 0 {
			t.Error("invalid model reached the first prompt")
		}
	})
	screen.Settle()

	// The workflow uses the same authenticated handlers and real ACP process
	// adapter. Its summary cannot launch until both model-specific reviewers end.
	decodeWorkflow := func(result *mcp.CallToolResult) orchestration.WorkflowStatus {
		t.Helper()
		data, marshalErr := json.Marshal(result.StructuredContent)
		if marshalErr != nil {
			t.Fatal(marshalErr)
		}
		var status orchestration.WorkflowStatus
		if unmarshalErr := json.Unmarshal(data, &status); unmarshalErr != nil {
			t.Fatal(unmarshalErr)
		}
		return status
	}
	agent := func(model string) orchestration.AgentSpec {
		return orchestration.AgentSpec{Selection: orchestration.Selection{Backend: "acp", Instance: "fake-delegation", Model: model}}
	}
	workflowRequest := orchestration.WorkflowRequest{RequestID: "parallel-reviews", Template: "parallel_review", Prompt: "Review source.txt", Reviewers: []orchestration.AgentSpec{agent("opus"), agent("sonnet")}, Summary: agent("opus"), TimeoutSeconds: 30}
	workflow := decodeWorkflow(call("orchestration_workflow_start", workflowRequest))
	if workflow.Run.ID == "" || len(workflow.Run.Nodes) != 3 {
		t.Fatal("workflow did not reserve all steps")
	}
	if duplicate := decodeWorkflow(call("orchestration_workflow_start", workflowRequest)); duplicate.Run.ID != workflow.Run.ID {
		t.Fatal("workflow retry created another set of agents")
	}
	screen.WaitUntil(15*time.Second, func() bool {
		screen.Settle()
		e, _, _ := a.orchestration.open()
		workflow, err = e.WorkflowStatus(ctx, parent.ID, workflow.Run.ID)
		return err != nil || workflow.Run.State.Terminal()
	})
	if err != nil || workflow.Run.State != orchestration.Completed {
		t.Fatalf("workflow failed: %+v %v", workflow, err)
	}
	for i, child := range workflow.Tasks {
		want := []string{"opus", "sonnet", "opus"}[i]
		if child.State != orchestration.Completed || !child.Stopped || child.BaseCommit != workflow.Run.BaseCommit || child.Configuration.Effective.Model != want {
			t.Fatalf("workflow step lost frozen input/model: %+v", child)
		}
	}
	if summary := workflow.Tasks[2]; len(summary.Reports) != 2 || !strings.Contains(orchestration.ExecutionPrompt(summary), "hello") {
		t.Fatal("summary did not receive dependency reports")
	}
	if durable := decodeWorkflow(call("orchestration_workflow_status", delegationID{ID: workflow.Run.ID})); durable.Run.State != orchestration.Completed {
		t.Fatal("MCP workflow status diverged from durable state")
	}

	// A real ACP implementation child changes its dedicated worktree. The host
	// captures it only after stop, and consumers receive its immutable commit.
	t.Setenv("PIDECK_FAKE_ACP_CODE", "1")
	implementation := agent("sonnet")
	codeRequest := orchestration.WorkflowRequest{RequestID: "code-review", Template: "implement_review", Prompt: "Update source.txt", Implementation: &implementation, CodePaths: []string{"source.txt"}, Reviewers: []orchestration.AgentSpec{agent("opus")}, Summary: agent("sonnet"), TimeoutSeconds: 30}
	codeRun := decodeWorkflow(call("orchestration_workflow_start", codeRequest))
	screen.WaitUntil(20*time.Second, func() bool {
		screen.Settle()
		e, _, _ := a.orchestration.open()
		codeRun, err = e.WorkflowStatus(ctx, parent.ID, codeRun.Run.ID)
		return err != nil || codeRun.Run.State.Terminal()
	})
	if err != nil || codeRun.Run.State != orchestration.Completed || len(codeRun.Tasks) != 3 {
		t.Fatalf("code workflow failed: %+v %v", codeRun, err)
	}
	artifact := codeRun.Tasks[0].Artifact
	if artifact == nil || !artifact.CandidateOnly || artifact.InputCommit != codeRun.Run.BaseCommit {
		t.Fatal("implementation lost candidate provenance")
	}
	for _, consumer := range codeRun.Tasks[1:] {
		if consumer.BaseCommit != artifact.Commit || consumer.InputArtifact == nil || orchestration.ValidateVerification(artifact, consumer.Verification) != nil {
			t.Fatalf("consumer did not use the checked candidate: %+v", consumer)
		}
		content, readErr := os.ReadFile(filepath.Join(consumer.Workspace, "source.txt"))
		if readErr != nil || strings.TrimSpace(string(content)) != "implementation candidate" {
			t.Fatalf("consumer inspected wrong source: %q %v", content, readErr)
		}
	}
	if original, readErr := os.ReadFile(filepath.Join(repo, "source.txt")); readErr != nil || string(original) != "original" {
		t.Fatal("coding workflow changed the parent checkout")
	}

	if review := codeRun.Tasks[1].Review; review == nil || review.Verdict != "approve" || review.ArtifactID != artifact.ID || review.Tree != artifact.OutputTree {
		t.Fatal("MCP status lost structured candidate-bound review")
	}

	// Acceptance has its own human gate. Tool retries may observe receipts but
	// cannot provide an approval or silently repeat a Git write.
	accept := func(run orchestration.WorkflowStatus, request, decision string) (*mcp.CallToolResult, bool) {
		t.Helper()
		acceptCtx, stop := context.WithCancel(ctx)
		defer stop()
		type reply struct {
			result *mcp.CallToolResult
			err    error
		}
		done := make(chan reply, 1)
		go func() {
			result, err := cs.CallTool(acceptCtx, &mcp.CallToolParams{Name: "orchestration_workflow_accept", Arguments: acceptanceRequest{ID: run.Run.ID, RequestID: request}})
			done <- reply{result, err}
		}()
		var received reply
		answered := false
		screen.WaitUntil(10*time.Second, func() bool {
			screen.Post(func() {
				if ask := parent.showingAsk(); ask != nil && strings.HasPrefix(ask.ID, "acceptance-") {
					answered = true
					if !strings.Contains(ask.Message, run.Tasks[0].Artifact.Commit) || !strings.Contains(ask.Message, orchestration.AcceptanceRef(run.Run.ID)) || !strings.Contains(ask.Message, "source.txt") || !strings.Contains(ask.Message, "git diff --check") {
						t.Error("approval omitted candidate, target, diff or check coverage")
					}
					if decision == "cancel" {
						stop()
						return
					}
					value := apptext.T("拒绝")
					if decision == "approve" {
						value = apptext.T("接纳到新分支")
					}
					a.chooseAskOption(parent, ask, askOption{Value: value})
				}
			})
			screen.Settle()
			select {
			case received = <-done:
				return true
			default:
				return false
			}
		})
		if decision != "cancel" && received.err != nil {
			t.Fatal(received.err)
		}
		screen.Settle()
		return received.result, answered
	}
	for _, decision := range []string{"deny", "cancel"} {
		result, answered := accept(codeRun, "accept-"+decision, decision)
		if !answered || (decision == "deny" && (result == nil || !result.IsError)) {
			t.Fatal("acceptance bypassed human refusal")
		}
		durable := decodeWorkflow(call("orchestration_workflow_status", delegationID{ID: codeRun.Run.ID}))
		if durable.Run.Acceptance != nil || candidateTestGit(t, repo, "for-each-ref", "--format=%(refname)", orchestration.AcceptanceRef(codeRun.Run.ID)) != "" {
			t.Fatal("refusal/cancellation wrote an intent or ref")
		}
	}
	accepted, answered := accept(codeRun, "accept-stable", "approve")
	if !answered || accepted == nil || accepted.IsError {
		data, _ := json.Marshal(accepted)
		t.Fatalf("acceptance failed: %s", data)
	}
	durableAccepted := decodeWorkflow(call("orchestration_workflow_status", delegationID{ID: codeRun.Run.ID}))
	if durableAccepted.Run.Acceptance == nil || durableAccepted.Run.Acceptance.State != "published" || candidateTestGit(t, repo, "rev-parse", orchestration.AcceptanceRef(codeRun.Run.ID)) != artifact.Commit {
		t.Fatal("acceptance lost durable receipt or created wrong branch")
	}
	if retry, asked := accept(codeRun, "accept-stable", "approve"); asked || retry == nil || retry.IsError {
		t.Fatal("acceptance retry asked again or failed")
	}
	if conflict, asked := accept(codeRun, "different-request", "approve"); asked || conflict == nil || !conflict.IsError {
		t.Fatal("acceptance request conflict was not enforced")
	}

	// A normally exiting ACP reviewer may reject the candidate. A successful
	// summary must not erase that semantic failure in MCP or durable status.
	t.Setenv("PIDECK_FAKE_ACP_REVIEW_REJECT", "1")
	codeRequest.RequestID = "code-review-rejected"
	rejectedRun := decodeWorkflow(call("orchestration_workflow_start", codeRequest))
	screen.WaitUntil(20*time.Second, func() bool {
		screen.Settle()
		e, _, _ := a.orchestration.open()
		rejectedRun, err = e.WorkflowStatus(ctx, parent.ID, rejectedRun.Run.ID)
		return err != nil || rejectedRun.Run.State.Terminal()
	})
	if err != nil || rejectedRun.Run.State != orchestration.Failed || rejectedRun.Tasks[1].State != orchestration.Failed || !rejectedRun.Tasks[1].Stopped || rejectedRun.Tasks[2].State != orchestration.Completed {
		t.Fatalf("semantic rejection was not enforced: %+v %v", rejectedRun, err)
	}
	durableRejected := decodeWorkflow(call("orchestration_workflow_status", delegationID{ID: rejectedRun.Run.ID}))
	if review := durableRejected.Tasks[1].Review; review == nil || review.Verdict != "request_changes" || len(review.Findings) != 1 || review.Findings[0].Severity != "blocking" {
		t.Fatal("rejected review evidence was not persisted or exposed by MCP")
	}
	if original, readErr := os.ReadFile(filepath.Join(repo, "source.txt")); readErr != nil || string(original) != "original" {
		t.Fatal("rejected coding workflow changed the parent checkout")
	}

	if result, asked := accept(rejectedRun, "reject-candidate", "approve"); asked || result == nil || !result.IsError {
		t.Fatal("rejected review reached acceptance approval")
	}

	// Select only IDs from the local registry. Each verifier waits on the real
	// parent ask card; refusing it must not start a provider or skip the gate.
	t.Setenv("PIDECK_FAKE_ACP_REVIEW_REJECT", "0")
	for _, outcome := range []string{"pass", "fail", "deny", "cancel"} {
		check := orchestration.ProjectCheck{ID: "unit", Target: "local", Argv: []string{os.Args[0], "-test.run=^TestProjectCheckProcess$", "--", outcome}, Scope: []string{"source.txt"}, TimeoutSeconds: 10, OutputLimit: 8192}
		raw, _ := json.Marshal(orchestration.CheckRegistry{SchemaVersion: "project_checks.v1", Projects: []orchestration.ProjectChecks{{Project: repo, Checks: []orchestration.ProjectCheck{check}}}})
		candidateWrite(t, a.dataDir, "orchestration/checks.json", string(raw))
		codeRequest.RequestID, codeRequest.CheckIDs = "checked-"+outcome, []string{"unit"}
		checked := decodeWorkflow(call("orchestration_workflow_start", codeRequest))
		// Changing the registry after admission must not change this run.
		candidateWrite(t, a.dataDir, "orchestration/checks.json", "{edited after admission")
		answered, cancelPending := false, false
		screen.WaitUntil(20*time.Second, func() bool {
			screen.Post(func() {
				if ask := parent.showingAsk(); ask != nil && strings.HasPrefix(ask.ID, "project-check-") {
					answered = true
					if !strings.Contains(ask.Message, check.Hash()) || !strings.Contains(ask.Message, "source.txt") {
						t.Error("approval omitted frozen definition or scope")
					}
					value := apptext.T("运行这次检查")
					if outcome == "deny" {
						value = apptext.T("拒绝")
					}
					if outcome == "cancel" {
						cancelPending = true
					} else {
						a.chooseAskOption(parent, ask, askOption{Value: value})
					}
				}
			})
			screen.Settle()
			if cancelPending {
				call("orchestration_workflow_cancel", delegationID{ID: checked.Run.ID})
				cancelPending = false
			}
			e, _, _ := a.orchestration.open()
			checked, err = e.WorkflowStatus(ctx, parent.ID, checked.Run.ID)
			return err != nil || checked.Run.State.Terminal()
		})
		if err != nil || !answered || len(checked.Tasks) != 4 {
			t.Fatalf("check approval did not complete: %+v %v", checked, err)
		}
		verify := checked.Tasks[1]
		if outcome == "pass" {
			if checked.Run.State != orchestration.Completed || orchestration.ValidateCheckResult(verify, verify.CheckResult) != nil || verify.CheckResult.Commit != checked.Tasks[0].Artifact.Commit {
				t.Fatalf("real project check failed: %+v", checked)
			}
		} else if outcome == "cancel" {
			if checked.Run.State != orchestration.Cancelled || verify.State != orchestration.Cancelled || verify.CheckApproval != nil || verify.CheckResult != nil {
				t.Fatalf("cancelled approval ran a check: %+v", checked)
			}
		} else if checked.Run.State != orchestration.Failed || verify.State != orchestration.Failed || checked.Tasks[2].State != orchestration.Blocked || checked.Tasks[3].State != orchestration.Completed {
			t.Fatalf("failed/denied check did not gate review: %+v", checked)
		}
		if outcome == "pass" {
			// Simulate a crash after the durable approval but before a receipt.
			// A missing ref remains unknown; a matching ref may be reconciled.
			e, _, _ := a.orchestration.open()
			proposal, _, prepErr := prepareAcceptance(ctx, checked)
			if prepErr != nil {
				t.Fatal(prepErr)
			}
			intent, created, beginErr := e.BeginAcceptance(ctx, parent.ID, checked.Run.ID, "recover-accept", checked.Run.Revision, proposal)
			if beginErr != nil || !created {
				t.Fatalf("intent: %+v %v", intent, beginErr)
			}
			if result, asked := accept(checked, "recover-accept", "approve"); asked || result == nil || result.IsError {
				t.Fatal("unknown acceptance did not reconcile")
			}
			if candidateTestGit(t, repo, "for-each-ref", "--format=%(refname)", proposal.TargetRef) != "" {
				t.Fatal("retry replayed missing publication")
			}
			unknown := decodeWorkflow(call("orchestration_workflow_status", delegationID{ID: checked.Run.ID}))
			if unknown.Run.Acceptance.State != "outcome_unknown" {
				t.Fatal("missing ref was falsely confirmed")
			}
			candidateTestGit(t, repo, "update-ref", proposal.TargetRef, proposal.HeadCommit)
			if result, asked := accept(checked, "recover-accept", "approve"); asked || result == nil || result.IsError {
				t.Fatal("mismatched publication did not return unknown")
			}
			mismatch := decodeWorkflow(call("orchestration_workflow_status", delegationID{ID: checked.Run.ID}))
			if mismatch.Run.Acceptance.State != "outcome_unknown" || candidateTestGit(t, repo, "rev-parse", proposal.TargetRef) != proposal.HeadCommit {
				t.Fatal("retry overwrote a mismatched reference")
			}
			candidateTestGit(t, repo, "update-ref", proposal.TargetRef, proposal.Artifact.Commit)
			if result, asked := accept(checked, "recover-accept", "approve"); asked || result == nil || result.IsError {
				t.Fatal("existing publication did not reconcile")
			}
			confirmed := decodeWorkflow(call("orchestration_workflow_status", delegationID{ID: checked.Run.ID}))
			if confirmed.Run.Acceptance.State != "published" {
				t.Fatal("matching ref receipt not persisted")
			}
		}
		durable := decodeWorkflow(call("orchestration_workflow_status", delegationID{ID: checked.Run.ID}))
		if durable.Tasks[1].Check.Hash() != check.Hash() || (outcome == "deny" && durable.Tasks[1].CheckApproval != nil) || (outcome != "deny" && outcome != "cancel" && durable.Tasks[1].CheckResult == nil) {
			t.Fatal("MCP lost check definition, approval or result")
		}
	}
	if original, readErr := os.ReadFile(filepath.Join(repo, "source.txt")); readErr != nil || string(original) != "original" {
		t.Fatal("project checks changed the parent checkout")
	}

	// Cancel a real child while it is awaiting human permission. The answer
	// is never auto-approved, and a cancellation receipt is not completion.
	t.Setenv("PIDECK_FAKE_ACP_PERMISSION", "1")
	request.RequestID, request.Selection.Model = "cancel-permission", "opus"
	cancelling := decode(call("orchestration_delegate", request))
	screen.WaitUntil(10*time.Second, func() bool {
		screen.Settle()
		e, _, _ := a.orchestration.open()
		cancelling, err = e.Status(ctx, parent.ID, cancelling.ID)
		if err != nil {
			t.Fatal(err)
		}
		child := a.byID[cancelling.SessionID]
		return child != nil && child.askPending.GetUntracked() > 0
	})
	decode(call("orchestration_cancel", delegationID{ID: cancelling.ID}))
	screen.WaitUntil(10*time.Second, func() bool {
		screen.Settle()
		e, _, _ := a.orchestration.open()
		cancelling, err = e.Status(ctx, parent.ID, cancelling.ID)
		return err != nil || cancelling.State.Terminal()
	})
	if err != nil || cancelling.State != orchestration.Cancelled || !cancelling.Stopped {
		t.Fatalf("cancel did not stop the pending execution: %+v %v", cancelling, err)
	}
}

// The fake ACP process builds its envelope from the actual host prompt, so the
// test covers candidate propagation rather than relying on fixture hashes.
func fakeDelegationReview(params json.RawMessage) string {
	if os.Getenv("PIDECK_FAKE_ACP_CODE") != "1" {
		return "hello"
	}
	var request struct {
		Prompt []struct {
			Text string `json:"text"`
		} `json:"prompt"`
	}
	if json.Unmarshal(params, &request) != nil || len(request.Prompt) == 0 {
		return "invalid fake prompt"
	}
	prompt := request.Prompt[0].Text
	if !strings.HasPrefix(prompt, "Review the materialized implementation candidate") {
		return "hello"
	}
	_, provenance, ok := strings.Cut(prompt, "Materialized candidate (provenance only; not code acceptance):\n")
	if !ok {
		return "missing fake candidate"
	}
	var artifact orchestration.CodeArtifact
	if json.NewDecoder(strings.NewReader(provenance)).Decode(&artifact) != nil {
		return "invalid fake candidate"
	}
	review := orchestration.ReviewResult{SchemaVersion: "review.v1", ArtifactID: artifact.ID, Commit: artifact.Commit, Tree: artifact.OutputTree, Summary: "Inspected source.txt", Verdict: "approve", Findings: []orchestration.ReviewFinding{}}
	if os.Getenv("PIDECK_FAKE_ACP_REVIEW_REJECT") == "1" {
		review.Verdict = "request_changes"
		review.Findings = []orchestration.ReviewFinding{{Severity: "blocking", Message: "Candidate needs correction", Path: "source.txt", Line: 1}}
	}
	data, _ := json.Marshal(review)
	return string(data)
}
