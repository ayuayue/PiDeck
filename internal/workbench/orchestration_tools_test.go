//go:build !js && !android && !ios

package workbench

// Checks the delegation boundary: only a trusted local parent turn may
// dispatch, and a host-managed worker cannot be driven from the chat UI.

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func orchestrationFixture(t *testing.T) (*app, *nsgotest.App, *session, *session, *session) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	if err := os.WriteFile(filepath.Join(home, "config.json"), []byte(`{"version":1,"scanPi":false,"telemetryEnabled":false,"autoModelCatalog":false}`), 0600); err != nil {
		t.Fatal(err)
	}
	// Scope cleanup runs first; finish its queued persistence before TempDir
	// removes the app data directory, including on Windows.
	t.Cleanup(configWrites.Wait)
	t.Cleanup(sessionDraftWrites.Wait)
	t.Cleanup(acpArchiveWrites.Wait)
	var a *app
	var parent, worker, foreign *session
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		trusted, untrusted := t.TempDir(), t.TempDir()
		a.addWorkspace(trusted)
		a.addWorkspace(untrusted)
		ws := a.workspaceOf(trusted)
		a.trustProject(ws)
		parent = a.blankSession(newSessionID(), ws, "Parent")
		worker = a.blankSession(newSessionID(), ws, "Worker")
		foreign = a.blankSession(newSessionID(), a.workspaceOf(untrusted), "Foreign")
		return core.View{}
	})
	t.Cleanup(a.closeDiag)
	t.Cleanup(a.orchestration.close)
	return a, screen, parent, worker, foreign
}

// graphAccess runs the graph-side gate the MCP caller posts to.
func graphAccess(screen *nsgotest.App, a *app, s *session, launch bool) (delegationAccess, error) {
	var access delegationAccess
	screen.Post(func() { access = a.delegationAccessOnGraph(context.Background(), s, launch) })
	screen.Settle()
	return access, access.err
}

func TestDelegationAccessRequiresTrustedParentTurn(t *testing.T) {
	a, screen, parent, worker, foreign := orchestrationFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	screen.Post(func() {
		if got := a.delegationAccessOnGraph(ctx, parent, true); got.err != context.Canceled {
			t.Error("a cancelled graph callback did not reject dispatch")
		}
		if got := a.delegationAccessOnGraph(context.Background(), nil, true); got.err == nil {
			t.Error("a missing parent did not reject dispatch")
		}
	})
	screen.Settle()
	if _, err := graphAccess(screen, a, foreign, false); err == nil {
		t.Fatal("an untrusted project could delegate")
	}
	access, err := graphAccess(screen, a, parent, false)
	if err != nil {
		t.Fatal(err)
	}
	if access.scope.Owner != parent.ID || access.scope.Project != parent.WS {
		t.Fatalf("wrong delegation scope: %+v", access.scope)
	}
	if _, err = graphAccess(screen, a, parent, true); err == nil {
		t.Fatal("dispatch was allowed without an active parent turn")
	}
	screen.Post(func() {
		parent.turns.Set([]turn{{ID: "turn-1", Status: chat.Running, Start: time.Now()}})
	})
	screen.Settle()
	access, err = graphAccess(screen, a, parent, true)
	if err != nil {
		t.Fatal(err)
	}
	if access.scope.Grant != "turn-1" || access.scope.Deadline.IsZero() {
		t.Fatalf("dispatch was not bound to the running turn: %+v", access.scope)
	}
	screen.Post(func() { worker.orchestrationID = "task-1" })
	screen.Settle()
	if _, err = graphAccess(screen, a, worker, false); err == nil {
		t.Fatal("a delegated worker could delegate again")
	}
	screen.Post(func() { parent.Target = target{Kind: targetSSH, Host: "example"} })
	screen.Settle()
	if _, err = graphAccess(screen, a, parent, false); err == nil {
		t.Fatal("a remote session could delegate")
	}
}

func TestDelegationWorkerIsReadOnlyInChat(t *testing.T) {
	a, screen, _, worker, _ := orchestrationFixture(t)
	screen.Post(func() {
		worker.orchestrationID = "task-1"
		worker.model.Set(modelInfo{ID: "chosen", Provider: "provider"})
		worker.thinking.Set("low")
	})
	screen.Settle()
	screen.Post(func() {
		if worker.canControlAgent() {
			t.Error("the chat UI can control a delegated worker")
		}
		archived := a.blankSession("delegate-0123456789abcdef0123456789abcdef", a.workspaceOf(worker.WS), "Archive")
		if archived.orchestrationID == "" || !archived.agentClosed {
			t.Error("archive did not retain managed ownership")
		}
		a.applyModel(worker, "other", "changed", false)
		a.applyThinking(worker, "high", false)
		before := worker.WS
		worker.draft.Set("must not send")
		a.sendDraft(worker, "")
		a.steer(worker, "must not steer", nil)
		a.switchBackend(worker, "acp", "other", func() *acpPreset { t.Error("worker backend lookup ran"); return nil })
		a.setSessionProject(worker, &workspace{Path: "different"})
		worker.agentClosed = true
		a.restartAgent(worker)
		a.ensureEngine(worker, func() { t.Error("archived worker was restarted") })
		if worker.WS != before || worker.backend != "" || worker.draft.GetUntracked() != "must not send" || worker.starting || !worker.agentClosed {
			t.Error("chat controls changed managed worker state")
		}
		if got := worker.model.GetUntracked(); got.ID != "chosen" || got.Provider != "provider" {
			t.Errorf("chat model switch reached the worker: %+v", got)
		}
		if got := worker.thinking.GetUntracked(); got != "low" {
			t.Errorf("chat thinking switch reached the worker: %q", got)
		}
	})
	screen.Settle()
}
