//go:build !js && !android && !ios

package workbench

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/orchestration"
)

// This subprocess is deliberately independent of provider credentials and the
// test environment. Modes arrive as literal argv, after Go's flag terminator.
func TestProjectCheckProcess(t *testing.T) {
	if len(os.Args) < 2 || os.Args[len(os.Args)-2] != "--" {
		return
	}
	switch os.Args[len(os.Args)-1] {
	case "pass":
		data, err := os.ReadFile("source.txt")
		if err != nil || !strings.Contains(string(data), "candidate") {
			os.Exit(3)
		}
		fmt.Print("inspected candidate")
	case "fail":
		fmt.Print("targeted test failed")
		os.Exit(7)
	case "modify":
		_ = os.WriteFile("source.txt", []byte("modified by check"), 0600)
	case "index_only":
		data, _ := os.ReadFile("source.txt")
		_ = os.WriteFile("source.txt", []byte("index differs"), 0600)
		if err := exec.Command("git", "add", "source.txt").Run(); err != nil {
			os.Exit(4)
		}
		_ = os.WriteFile("source.txt", data, 0600)
	case "untracked":
		_ = os.WriteFile("new-file.txt", []byte("untracked"), 0600)
	case "sleep":
		time.Sleep(30 * time.Second)
	case "overflow":
		fmt.Print(strings.Repeat("x", 100000))
	case "invalid_utf8":
		_, _ = os.Stdout.Write([]byte{0xff, 0xff, 0xff})
	default:
		os.Exit(8)
	}
}

func TestRunProjectCheckBindsCandidateAndBoundsExecution(t *testing.T) {
	for _, mode := range []string{"pass", "fail", "modify", "index_only", "untracked", "sleep", "overflow", "invalid_utf8", "no_approval", "wrong_env", "pre_modified", "missing_executable", "cancelled"} {
		t.Run(mode, func(t *testing.T) {
			f := newCandidateFixture(t)
			candidateWrite(t, f.tree, "source.txt", "updated candidate\n")
			artifact, err := captureDelegationCandidate(f.ctx, f.data, f.task, f.tree, f.base)
			if err != nil {
				t.Fatal(err)
			}
			check := orchestration.ProjectCheck{ID: "unit", Target: "local", Argv: []string{os.Args[0], "-test.run=^TestProjectCheckProcess$", "--", mode}, Scope: []string{"source.txt"}, TimeoutSeconds: 1, OutputLimit: 1024}
			task := orchestration.Task{ID: strings.Repeat("2", 32), Scope: f.task.Scope, InputCommit: artifact.Commit, InputArtifact: artifact, Check: &check, Role: "verify"}
			workspace, _, err := prepareDelegationWorkspace(f.ctx, f.data, task)
			if err != nil {
				t.Fatal(err)
			}
			task.Workspace = workspace
			env, hash := projectCheckEnvironment()
			task.CheckApproval = &orchestration.CheckApproval{EnvHash: hash, ApprovedAt: time.Now().UTC()}
			task.CheckApproval.BindingHash = orchestration.CheckApprovalHash(task, workspace, hash)
			ctx := f.ctx
			switch mode {
			case "no_approval":
				task.CheckApproval = nil
			case "wrong_env":
				env = append(env, "UNAPPROVED=1")
			case "pre_modified":
				candidateWrite(t, workspace, "source.txt", "wrong snapshot\n")
			case "missing_executable":
				check.Argv[0] = filepath.Join(workspace, "missing-executable")
				task.CheckApproval.BindingHash = orchestration.CheckApprovalHash(task, workspace, hash)
			case "cancelled":
				check.Argv[len(check.Argv)-1] = "sleep"
				task.CheckApproval.BindingHash = orchestration.CheckApprovalHash(task, workspace, hash)
				cancelled, cancel := context.WithCancel(ctx)
				ctx = cancelled
				timer := time.AfterFunc(300*time.Millisecond, cancel)
				defer timer.Stop()
				defer cancel()
			}
			evidence, stopped := runProjectCheck(ctx, task, workspace, env)
			if evidence.FinishedAt.IsZero() || len(evidence.Output) > check.OutputLimit || evidence.Tree != artifact.OutputTree || evidence.DefinitionHash != check.Hash() {
				t.Fatalf("lost evidence binding or output bound: %+v", evidence)
			}
			switch mode {
			case "pass", "invalid_utf8":
				if !stopped || orchestration.ValidateCheckResult(task, evidence) != nil {
					t.Fatalf("valid check failed: %+v stopped=%v", evidence, stopped)
				}
			case "sleep", "overflow", "cancelled":
				if stopped || evidence.Passed || (mode == "sleep" && !evidence.TimedOut) || (mode == "overflow" && !evidence.Truncated) || (mode == "cancelled" && !evidence.Cancelled) {
					t.Fatalf("forced stop falsely certified: %+v stopped=%v", evidence, stopped)
				}
			default:
				if !stopped || evidence.Passed || evidence.Error == "" {
					t.Fatalf("invalid check passed: %+v stopped=%v", evidence, stopped)
				}
			}
			if mode == "no_approval" || mode == "wrong_env" || mode == "pre_modified" || mode == "missing_executable" {
				if !evidence.StartedAt.IsZero() {
					t.Fatal("rejected check started a process")
				}
			}
			if got := candidateTestGit(t, f.repo, "rev-parse", "HEAD"); got != f.base {
				t.Fatal("check moved parent HEAD")
			}
		})
	}
}

func TestProjectCheckRegistryIsLocalAndFailsClosed(t *testing.T) {
	a := &app{dataDir: t.TempDir()}
	project, other := t.TempDir(), t.TempDir()
	if checks, err := a.projectChecks(project); err != nil || len(checks) != 0 {
		t.Fatalf("missing registry blocked ordinary dispatch: %v", err)
	}
	check := orchestration.ProjectCheck{ID: "unit", Target: "local", Argv: []string{os.Args[0]}, Scope: []string{"."}, TimeoutSeconds: 10, OutputLimit: 1024}
	raw, _ := json.Marshal(orchestration.CheckRegistry{SchemaVersion: "project_checks.v1", Projects: []orchestration.ProjectChecks{{Project: project, Checks: []orchestration.ProjectCheck{check}}}})
	candidateWrite(t, a.dataDir, "orchestration/checks.json", string(raw))
	if checks, err := a.projectChecks(project); err != nil || len(checks) != 1 {
		t.Fatalf("local registry unavailable: %v", err)
	}
	if checks, err := a.projectChecks(other); err != nil || len(checks) != 0 {
		t.Fatalf("registry crossed project scope: %v", err)
	}
	candidateWrite(t, a.dataDir, "orchestration/checks.json", "{bad json")
	if _, err := a.projectChecks(project); err == nil {
		t.Fatal("corrupt registry accepted")
	}
	for _, item := range backupItems {
		if item == "orchestration" || item == "orchestration/checks.json" {
			t.Fatal("settings import may confer check authority")
		}
	}
	t.Setenv("PIDECK_CHECK_SECRET", "not-for-the-check")
	env, _ := projectCheckEnvironment()
	if strings.Contains(strings.Join(env, "\n"), "not-for-the-check") {
		t.Fatal("unapproved environment leaked")
	}
}
