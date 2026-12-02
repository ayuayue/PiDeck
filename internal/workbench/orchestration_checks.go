//go:build !js && !android && !ios

package workbench

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/orchestration"
)

// The registry is deliberately outside projects and settings backups. Importing
// a repository or a settings archive must not grant host command authority.
func (a *app) projectChecks(project string) ([]orchestration.ProjectCheck, error) {
	path := filepath.Join(a.dataDir, "orchestration", "checks.json")
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, (256<<10)+1))
	if err != nil {
		return nil, err
	}
	registry, err := orchestration.ParseCheckRegistry(raw)
	if err != nil {
		return nil, err
	}
	var checks []orchestration.ProjectCheck
	matched := false
	for _, p := range registry.Projects {
		if samePath(p.Project, project) {
			if matched {
				return nil, errors.New("ambiguous project in check registry")
			}
			checks, matched = p.Checks, true
		}
	}
	return checks, nil
}

func (a *app) executeProjectCheck(ctx context.Context, task orchestration.Task, prepared orchestration.Preparation, checkpoint func(orchestration.Preparation) error, verification *orchestration.Verification) orchestration.Result {
	result := orchestration.Result{Stopped: true, Verification: verification}
	if task.Check == nil || task.Check.Validate() != nil || task.InputArtifact == nil {
		result.Error = "invalid frozen project check"
		return result
	}
	env, envHash := projectCheckEnvironment()
	approval, err := a.approveProjectCheck(ctx, task, prepared.Workspace, envHash)
	if err != nil {
		result.Error = err.Error()
		return result
	}
	prepared.CheckApproval = approval
	if err = checkpoint(prepared); err != nil {
		result.Error = err.Error()
		return result
	}
	task.Workspace, task.CheckApproval = prepared.Workspace, approval
	result.CheckResult, result.Stopped = runProjectCheck(ctx, task, prepared.Workspace, env)
	evidence := result.CheckResult
	result.Output = fmt.Sprintf("Project check: %s\nDefinition: %s\nArtifact: %s\nCommit: %s\nTree: %s\nPassed: %t\nExit code: %d\nTimed out: %t\nCancelled: %t\nTruncated: %t\n\n%s", evidence.CheckID, evidence.DefinitionHash, evidence.ArtifactID, evidence.Commit, evidence.Tree, evidence.Passed, evidence.ExitCode, evidence.TimedOut, evidence.Cancelled, evidence.Truncated, evidence.Output)
	if !evidence.Passed {
		result.Error = "project check failed: " + evidence.Error
	}
	return result
}

// Only platform/toolchain location variables are inherited. Provider tokens,
// proxy credentials, and session-specific environment do not enter checks.
func projectCheckEnvironment() ([]string, string) {
	var env []string
	for _, key := range []string{"PATH", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "SystemRoot", "WINDIR", "TMP", "TEMP", "TMPDIR", "GOPATH", "GOCACHE"} {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	raw, _ := json.Marshal(env)
	sum := sha256.Sum256(raw)
	return env, hex.EncodeToString(sum[:])
}

func (a *app) approveProjectCheck(ctx context.Context, task orchestration.Task, workspace, envHash string) (*orchestration.CheckApproval, error) {
	answer := make(chan bool, 1)
	approval := &orchestration.CheckApproval{EnvHash: envHash, BindingHash: orchestration.CheckApprovalHash(task, workspace, envHash)}
	argv, _ := json.Marshal(task.Check.Argv)
	scope, _ := json.Marshal(task.Check.Scope)
	authorize := apptext.T("运行这次检查")
	ask := &extensionAsk{ID: "project-check-" + task.ID, Method: "select", Title: apptext.T("批准项目检查"),
		Message: apptext.T("此命令以当前用户权限运行，工作区隔离不是安全沙箱。仅继承系统路径、用户目录、临时目录与 Go 缓存环境。批准仅对本次候选和检查定义生效。") + fmt.Sprintf("\n\nProject: %s\nCheck: %s\nArgv: %s\nScope: %s\nTarget: local\nCwd: %s\nArtifact: %s\nCommit: %s\nTree: %s\nDefinition: %s\nEnvironment: %s\nTimeout: %ds\nOutput limit: %d bytes", task.Scope.Project, task.Check.ID, argv, scope, workspace, task.InputArtifact.ID, task.InputArtifact.Commit, task.InputArtifact.OutputTree, task.Check.Hash(), envHash, task.Check.TimeoutSeconds, task.Check.OutputLimit),
		Options: []string{authorize, apptext.T("拒绝")}, ACPReply: func(value string) {
			select {
			case answer <- value == authorize:
			default:
			}
		}}
	var parent *session
	a.cx.Post(func() {
		parent = a.byID[task.Scope.Owner]
		if ctx.Err() != nil || parent == nil || a.delegationAccessOnGraph(ctx, parent, false).err != nil {
			answer <- false
			return
		}
		a.enqueueAsk(parent, ask)
	})
	defer a.cx.Post(func() {
		if parent != nil {
			a.dropAsk(parent, ask)
		}
	})
	select {
	case yes := <-answer:
		if !yes {
			return nil, errors.New("project check approval denied or unavailable")
		}
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	// Trust and ownership can change while the approval card is open.
	if _, err := a.delegationAccess(ctx, parent, false); err != nil {
		return nil, err
	}
	approval.ApprovedAt = time.Now().UTC()
	return approval, nil
}

// checkOutput keeps a bounded prefix. Exceeding the limit cancels execution;
// a clipped success prefix can never be promoted into passing evidence.
type checkOutput struct {
	mu        sync.Mutex
	data      []byte
	limit     int
	truncated bool
	cancel    context.CancelFunc
}

func (o *checkOutput) Write(p []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	n := len(p)
	remaining := o.limit - len(o.data)
	if n > remaining {
		o.data = append(o.data, p[:remaining]...)
		o.truncated = true
		o.cancel()
	} else {
		o.data = append(o.data, p...)
	}
	return n, nil
}

func runProjectCheck(ctx context.Context, task orchestration.Task, workspace string, env []string) (*orchestration.CheckResult, bool) {
	check, artifact := task.Check, task.InputArtifact
	evidence := &orchestration.CheckResult{CheckID: check.ID, DefinitionHash: check.Hash(), ArtifactID: artifact.ID, Commit: artifact.Commit, Tree: artifact.OutputTree, ExitCode: -1}
	defer func() { evidence.FinishedAt = time.Now().UTC() }()
	if err := orchestration.ValidateCheckApproval(task, workspace, task.CheckApproval); err != nil {
		evidence.Error = err.Error()
		return evidence, true
	}
	rawEnv, _ := json.Marshal(env)
	sum := sha256.Sum256(rawEnv)
	if hex.EncodeToString(sum[:]) != task.CheckApproval.EnvHash {
		evidence.Error = "project check environment changed after approval"
		return evidence, true
	}
	evidence.ApprovalHash = task.CheckApproval.BindingHash
	git := candidateGit{project: task.Scope.Project, workspace: workspace}
	if err := checkWorkspaceUnchanged(ctx, git, artifact.Commit); err != nil {
		evidence.Error = err.Error()
		return evidence, true
	}
	commandCtx, cancel := context.WithTimeout(ctx, time.Duration(check.TimeoutSeconds)*time.Second)
	defer cancel()
	output := &checkOutput{limit: check.OutputLimit, cancel: cancel}
	cmd := exec.CommandContext(commandCtx, check.Argv[0], check.Argv[1:]...)
	cmd.Dir, cmd.Env = workspace, env
	cmd.Stdout, cmd.Stderr, cmd.WaitDelay = output, output, 2*time.Second
	hideWindow(cmd)
	// The pending approval is not execution. Only record a start once Start
	// succeeds; a failed launch has no process whose stop needs reconciling.
	if err := cmd.Start(); err != nil {
		evidence.Error = err.Error()
		return evidence, true
	}
	evidence.StartedAt = time.Now().UTC()
	err := cmd.Wait()
	evidence.ExitCode = cmd.ProcessState.ExitCode()
	evidence.Output = strings.ToValidUTF8(string(output.data), "�")
	// Replacement of an incomplete UTF-8 suffix must not exceed the byte cap.
	if len(evidence.Output) > check.OutputLimit {
		evidence.Output = evidence.Output[:check.OutputLimit]
		for !utf8.ValidString(evidence.Output) {
			evidence.Output = evidence.Output[:len(evidence.Output)-1]
		}
	}
	evidence.Truncated = output.truncated
	evidence.Cancelled = ctx.Err() != nil
	evidence.TimedOut = errors.Is(commandCtx.Err(), context.DeadlineExceeded)
	if err != nil {
		evidence.Error = err.Error()
	}
	if commandCtx.Err() != nil || evidence.Truncated || errors.Is(err, exec.ErrWaitDelay) {
		// Killing/reaping the root cannot certify detached descendants. Keep
		// capacity and block consumers until the unresolved execution is examined.
		return evidence, false
	}
	if err == nil {
		if err = checkWorkspaceUnchanged(ctx, git, artifact.Commit); err != nil {
			evidence.Error = err.Error()
		}
	}
	evidence.Passed = err == nil
	return evidence, true
}

func checkWorkspaceUnchanged(ctx context.Context, git candidateGit, commit string) error {
	// No agent ever receives this verifier workspace. Compare both tracked
	// states to the frozen candidate, including its index, plus untracked files.
	for _, args := range [][]string{{"diff", "--no-ext-diff", "--no-textconv", "--exit-code", commit, "--"}, {"diff", "--cached", "--no-ext-diff", "--no-textconv", "--exit-code", commit, "--"}, {"ls-files", "--others", "--exclude-standard"}} {
		out, err := git.run(ctx, append([]string{"-C", git.workspace}, args...)...)
		if err != nil || out != "" {
			return errors.New("project check workspace differs from the frozen candidate")
		}
	}
	return nil
}
