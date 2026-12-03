//go:build !js && !android && !ios

package workbench

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"example.com/pideck/internal/orchestration"
)

// Delegated session IDs also preserve host ownership when archives are reopened.
func delegationTaskID(sessionID string) string {
	id, ok := strings.CutPrefix(sessionID, "delegate-")
	if !ok || len(id) != 32 {
		return ""
	}
	if _, err := hex.DecodeString(id); err != nil {
		return ""
	}
	return id
}

type delegationExecutor struct{ app *app }
type delegationCreated struct {
	session *session
	started delegationStop
}
type delegationReady struct {
	session *session
	pi      *piClient
	acp     *acpClient
	sid     string
	options []acpConfigOption
	err     error
}

func (x delegationExecutor) Execute(ctx context.Context, task orchestration.Task, checkpoint func(orchestration.Preparation) error) (result orchestration.Result) {
	a := x.app
	result.Stopped = true
	worktree, base, err := prepareDelegationWorkspace(ctx, a.dataDir, task)
	if err != nil {
		result.Error = err.Error()
		return
	}
	prepared := orchestration.Preparation{SessionID: "delegate-" + task.ID, Workspace: worktree, BaseCommit: base}
	if err = checkpoint(prepared); err != nil {
		result.Error = err.Error()
		return
	}
	if task.InputArtifact != nil {
		result.Verification, err = verifyDelegationCandidate(ctx, task, worktree)
		if err != nil {
			result.Error = "candidate verification failed: " + err.Error()
			return
		}
	}
	if task.Role == "verify" {
		return a.executeProjectCheck(ctx, task, prepared, checkpoint, result.Verification)
	}
	var preset *acpPreset
	selection := task.Configuration.Resolved
	if selection.Backend == "acp" {
		preset = acpPresetIn(readACPPresetList(a.acpDir()), selection.Instance)
		if preset == nil {
			result.Error = "ACP preset no longer exists"
			return
		}
	}
	if selection.Backend == "native" {
		if selection.Instance != codexNativeID {
			result.Error = "unknown native agent instance"
			return
		}
		native := nativeCodexPreset()
		preset = &native
	}
	ready := make(chan delegationReady, 1)
	var worker *session
	var stopStartup func()
	created := make(chan delegationCreated, 1)
	a.cx.Post(func() {
		if ctx.Err() != nil {
			created <- delegationCreated{}
			return
		}
		var ws *workspace
		for _, w := range a.workspaces.GetUntracked() {
			if w.Path == task.Scope.Project && !w.Target.remote() {
				ws = w
				break
			}
		}
		if ws == nil || !a.projectTrusted(ws) {
			created <- delegationCreated{}
			return
		}
		s := a.blankSession(prepared.SessionID, ws, task.ID[:8])
		s.WS = worktree
		if task.Scope.Owner != desktopWorkflowOwner {
			s.Parent = task.Scope.Owner
		}
		s.orchestrationID = task.ID
		s.agentClosed = false // Only this durable host launch can reopen the worker.
		s.backend = selection.Backend
		if preset != nil {
			s.backend = "acp" // External sessions share the archived transcript and turn projection.
			s.acpPreset = preset.ID
		}
		if selection.Backend == "native" {
			s.codexLaunch = codexLaunchSettings{model: selection.Model, effort: selection.Thinking, readOnly: task.WorkflowID != "" && task.Role != "implement"}
		}
		s.model.Set(modelInfo{ID: selection.Model, Provider: selection.Provider})
		s.thinking.Set(selection.Thinking)
		ws.Sessions.Update(func(ss []*session) []*session { return append([]*session{s}, ss...) })
		a.touch(s)
		a.sessionCreated(s, "task")
		sent := false
		publish := func(value delegationReady) {
			if !sent {
				sent = true
				ready <- value
			}
		}
		a.cx.Batch(func() {
			a.ensureEngine(s, func() {
				if ctx.Err() != nil {
					return
				}
				publish(delegationReady{session: s, pi: s.engine, acp: s.acp, sid: s.acpSID, options: append([]acpConfigOption(nil), s.acpOptions.GetUntracked()...)})
			})
			stopStartup = a.cx.Effect(func() {
				if s.status.Get() == statusFailed {
					publish(delegationReady{err: errors.New(s.notice.GetUntracked())})
				}
			})
		})
		created <- delegationCreated{session: s, started: delegationStop{pi: s.engine, acp: s.acp, pendingPi: s.piStarting, pendingACP: s.acpStarting}}
	})
	// An accepted graph callback either publishes its session or sees cancellation.
	// A queued callback can never launch after this executor has timed out.
	var started delegationStop
	select {
	case value := <-created:
		worker, started = value.session, value.started
	case <-ctx.Done():
		result.Error = ctx.Err().Error()
		result.Stopped = false
		go func() {
			select {
			case late := <-created:
				if late.session != nil {
					a.stopDelegationWorker(late.session, late.started)
				}
			case <-a.lifetime.Done():
			}
		}()
		return
	}
	defer a.cx.Post(func() {
		if stopStartup != nil {
			stopStartup()
		}
	})
	if worker == nil {
		result.Error = "project is unavailable or no longer trusted"
		return
	}
	result.Stopped = false
	defer func() {
		result.Stopped = a.stopDelegationWorker(worker, started)
		if task.Role == "implement" && result.Stopped && result.Error == "" && ctx.Err() == nil {
			result.Artifact, err = captureDelegationCandidate(ctx, a.dataDir, task, worktree, base)
			if err != nil {
				result.Error = "candidate snapshot failed: " + err.Error()
			}
		}
	}()
	var backend delegationReady
	select {
	case backend = <-ready:
	case <-ctx.Done():
		result.Error = ctx.Err().Error()
		return
	}
	if backend.pi != nil {
		started.pi = backend.pi
	}
	if backend.acp != nil {
		started.acp = backend.acp
	}
	if backend.err != nil {
		result.Error = backend.err.Error()
		return
	}
	a.cx.Post(func() {
		if stopStartup != nil {
			stopStartup()
			stopStartup = nil
		}
	})
	effective, err := applyDelegationConfig(ctx, selection, backend.pi, backend.acp, backend.sid, backend.options)
	if err != nil {
		result.Error = err.Error()
		return
	}
	prepared.Effective = &effective
	if err = checkpoint(prepared); err != nil {
		result.Error = err.Error()
		return
	}
	finished := make(chan orchestration.Result, 1)
	var stopWatching func()
	a.cx.Post(func() {
		if ctx.Err() != nil || a.byID[worker.ID] != worker || worker.orchestrationID != task.ID {
			return
		}
		ws := a.workspaceFor(target{}, task.Scope.Project)
		if ws == nil || !a.projectTrusted(ws) {
			finished <- orchestration.Result{Error: "project trust was revoked"}
			return
		}
		worker.model.Set(modelInfo{ID: effective.Model, Provider: effective.Provider})
		worker.thinking.Set(effective.Thinking)
		worker.orchestrationPrompt = true
		turnID := a.submitTurn(worker, orchestration.ExecutionPrompt(task), nil, false)
		worker.orchestrationPrompt = false
		if turnID == "" {
			finished <- orchestration.Result{Error: "worker prompt could not be submitted"}
			return
		}
		a.cx.Batch(func() {
			stopWatching = a.cx.Effect(func() {
				status, why := taskTurnOutcome(worker, turnID)
				if status == "" {
					return
				}
				stopWatching()
				output := ""
				for _, t := range worker.turns.GetUntracked() {
					if t.ID == turnID {
						output = delegationTurnOutput(t)
						break
					}
				}
				if status != taskOK && why == "" {
					why = "worker did not finish normally"
				}
				finished <- orchestration.Result{Output: output, Error: why}
			})
		})
	})
	defer a.cx.Post(func() {
		if stopWatching != nil {
			stopWatching()
		}
	})
	select {
	case done := <-finished:
		result.Output = done.Output
		result.Error = done.Error
	case <-ctx.Done():
		result.Error = ctx.Err().Error()
	}
	return
}

// Worktrees are retained as artifacts; creation never merges, resets, commits,
// or deletes the user's checkout. A dirty input cannot be represented by HEAD.
func checkDelegationCheckout(ctx context.Context, project string) error {
	root, err := delegationGit(ctx, project, "rev-parse", "--show-toplevel")
	if err != nil {
		return err
	}
	absolute, err := filepath.Abs(project)
	if err != nil {
		return err
	}
	if !samePath(filepath.Clean(root), filepath.Clean(absolute)) {
		return errors.New("delegation requires the registered project to be its Git root")
	}
	dirty, err := delegationGit(ctx, project, "status", "--porcelain", "--untracked-files=normal")
	if err != nil {
		return err
	}
	if dirty != "" {
		return errors.New("delegation requires a clean Git checkout; commit or stash changes first")
	}
	return nil
}

func delegationGit(ctx context.Context, project string, args ...string) (string, error) {
	commandCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	out := &ringBuffer{limit: 8192}
	cmd := gitCommand(commandCtx, target{}, project, args...)
	cmd.Stdout, cmd.Stderr = out, out
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("delegation git: %w: %.800s", err, out.String())
	}
	return strings.TrimSpace(out.String()), nil
}

func prepareDelegationWorkspace(ctx context.Context, dataDir string, task orchestration.Task) (string, string, error) {
	project := task.Scope.Project
	if err := checkDelegationCheckout(ctx, project); err != nil {
		return "", "", err
	}
	revision := "HEAD"
	if task.InputCommit != "" {
		if len(task.InputCommit) != 40 && len(task.InputCommit) != 64 {
			return "", "", errors.New("invalid frozen commit")
		}
		if _, err := hex.DecodeString(task.InputCommit); err != nil {
			return "", "", err
		}
		revision = task.InputCommit
	}
	base, err := delegationGit(ctx, project, "rev-parse", "--verify", revision+"^{commit}")
	if err != nil {
		return "", "", err
	}
	path := filepath.Join(dataDir, "orchestration", "worktrees", task.ID)
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return "", "", err
	}
	if _, err = delegationGit(ctx, project, "worktree", "add", "--detach", path, base); err != nil {
		return "", "", err
	}
	return path, base, nil
}

func delegationTurnOutput(t turn) string {
	if t.Final != "" {
		return t.Final
	}
	var b strings.Builder
	for _, step := range t.Steps {
		if step.Text == "" {
			continue
		}
		if b.Len() >= 64<<10 {
			// Never let a clipped JSON prefix pass the structured review gate.
			return b.String() + "\n[output truncated]"
		}
		remaining := (64 << 10) - b.Len()
		text := step.Text
		truncated := len(text) > remaining
		if truncated {
			text = text[:remaining]
			for !utf8.ValidString(text) {
				text = text[:len(text)-1]
			}
		}
		b.WriteString(text)
		b.WriteByte('\n')
		if truncated {
			return b.String() + "[output truncated]"
		}
	}
	return b.String()
}

type delegationStop struct {
	pi         *piClient
	acp        *acpClient
	pendingPi  <-chan *piClient
	pendingACP <-chan *acpClient
}

// Root-process exit is observable; detached descendants are not certified by
// this receipt. No workspace is deleted or automatically accepted on its basis.
func (a *app) stopDelegationWorker(s *session, known delegationStop) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 9*time.Second)
	defer cancel()
	captured := make(chan delegationStop, 1)
	a.cx.Post(func() {
		if a.byID[s.ID] != s {
			captured <- delegationStop{pi: s.engine, acp: s.acp, pendingPi: s.piStarting, pendingACP: s.acpStarting}
			return
		}
		stop := delegationStop{pi: s.engine, acp: s.acp, pendingPi: s.piStarting, pendingACP: s.acpStarting}
		// Transfer pending-client ownership before the normal UI detach path.
		s.piStarting = nil
		s.acpStarting = nil
		a.closeAgent(s)
		captured <- stop
	})
	var stop delegationStop
	select {
	case stop = <-captured:
	case <-ctx.Done():
		return false
	}
	// Session exit callbacks may already have cleared the current pointers.
	// Preserve the exact clients/channels observed during this launch.
	if stop.pi == nil {
		stop.pi = known.pi
	}
	if stop.acp == nil {
		stop.acp = known.acp
	}
	if stop.pendingPi == nil {
		stop.pendingPi = known.pendingPi
	}
	if stop.pendingACP == nil {
		stop.pendingACP = known.pendingACP
	}
	if stop.pi == nil && stop.pendingPi != nil {
		select {
		case stop.pi = <-stop.pendingPi:
		case <-ctx.Done():
			return false
		}
	}
	if stop.acp == nil && stop.pendingACP != nil {
		select {
		case stop.acp = <-stop.pendingACP:
		case <-ctx.Done():
			return false
		}
	}
	stopped := make(chan bool, 1)
	go func() {
		if stop.pi != nil {
			stop.pi.stop()
			stop.pi.mu.Lock()
			exited := stop.pi.exited
			stop.pi.mu.Unlock()
			if exited == nil {
				stopped <- false
				return
			}
			select {
			case <-exited:
			default:
				stopped <- false
				return
			}
		}
		if stop.acp != nil {
			stop.acp.stop()
			select {
			case <-stop.acp.exited:
			default:
				stopped <- false
				return
			}
		}
		stopped <- true
	}()
	select {
	case ok := <-stopped:
		return ok
	case <-ctx.Done():
		return false
	}
}
