//go:build !js && !android && !ios

package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"example.com/pideck/internal/orchestration"
)

func delegationOption(id, category, current, values string) acpConfigOption {
	return acpConfigOption{ID: id, Category: category, Type: "select", CurrentValue: acpTextValue(current), Values: json.RawMessage(values)}
}
func TestDelegationACPModelBeforeDynamicParameters(t *testing.T) {
	model := delegationOption("model", "model", "cheap", `[{"value":"cheap","name":"Cheap"},{"value":"deep","name":"Deep"}]`)
	low := delegationOption("reasoning", "thought_level", "low", `[{"value":"low","name":"Low"}]`)
	high := delegationOption("reasoning", "thought_level", "low", `[{"value":"low","name":"Low"},{"value":"high","name":"High"}]`)
	calls := []string{}
	effective, err := applyACPDelegationConfig(context.Background(), orchestration.Selection{Backend: "acp", Instance: "agent", Model: "deep", Thinking: "high"}, []acpConfigOption{model, low}, func(o acpConfigOption, v acpConfigValue) ([]acpConfigOption, error) {
		calls = append(calls, o.ID+":"+v.text())
		if o.ID == "model" {
			model.CurrentValue = v
			return []acpConfigOption{model, high}, nil
		}
		high.CurrentValue = v
		return []acpConfigOption{model, high}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(calls, ",") != "model:deep,reasoning:high" || effective.Model != "deep" || effective.Thinking != "high" {
		t.Fatalf("wrong configuration: calls=%v effective=%+v", calls, effective)
	}
}
func TestDelegationACPRejectsUnconfirmedOrPermissionChanges(t *testing.T) {
	model := delegationOption("model", "model", "cheap", `[{"value":"cheap","name":"Cheap"},{"value":"deep","name":"Deep"}]`)
	unchanged := func(acpConfigOption, acpConfigValue) ([]acpConfigOption, error) { return []acpConfigOption{model}, nil }
	if _, err := applyACPDelegationConfig(context.Background(), orchestration.Selection{Model: "deep"}, []acpConfigOption{model}, unchanged); err == nil || !strings.Contains(err.Error(), "unconfirmed") {
		t.Fatalf("unconfirmed model accepted: %v", err)
	}
	called := false
	mode := delegationOption("mode", "mode", "ask", `[{"value":"allow","name":"Allow"}]`)
	_, err := applyACPDelegationConfig(context.Background(), orchestration.Selection{Options: map[string]string{"mode": "allow"}}, []acpConfigOption{model, mode}, func(acpConfigOption, acpConfigValue) ([]acpConfigOption, error) { called = true; return nil, nil })
	if err == nil || called {
		t.Fatal("model configuration escalated permission mode")
	}
	if _, err := applyACPDelegationConfig(context.Background(), orchestration.Selection{}, nil, unchanged); err == nil {
		t.Fatal("unobservable backend model was accepted")
	}
}
func TestDelegationWorkspaceIsolatesChangesAndRejectsDirtyInput(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	repo := t.TempDir()
	git := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", repo}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git("init")
	git("config", "user.name", "PiDeck Test")
	git("config", "user.email", "test@example.invalid")
	if err := os.WriteFile(filepath.Join(repo, "source.txt"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	git("add", "source.txt")
	git("commit", "-m", "base")
	head := git("rev-parse", "HEAD")
	task := orchestration.Task{ID: "independent", Scope: orchestration.Scope{Project: repo}}
	data := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	tree, base, err := prepareDelegationWorkspace(ctx, data, task)
	if err != nil {
		t.Fatal(err)
	}
	// Removing this test's disposable worktree is not product cleanup behavior.
	t.Cleanup(func() { cmd := exec.Command("git", "-C", repo, "worktree", "remove", "--force", tree); _ = cmd.Run() })
	if base != head || filepath.Clean(tree) == filepath.Clean(repo) {
		t.Fatal("worktree did not use the frozen base")
	}
	if err = os.WriteFile(filepath.Join(tree, "source.txt"), []byte("worker edit"), 0600); err != nil {
		t.Fatal(err)
	}
	original, err := os.ReadFile(filepath.Join(repo, "source.txt"))
	if err != nil || string(original) != "original" || git("rev-parse", "HEAD") != head {
		t.Fatal("worker changed the caller checkout")
	}
	// Later commits in the caller checkout must not change an admitted
	// workflow's input. Each step materializes its original commit.
	if err = os.WriteFile(filepath.Join(repo, "source.txt"), []byte("later commit"), 0600); err != nil {
		t.Fatal(err)
	}
	git("add", "source.txt")
	git("commit", "-m", "later")
	task.ID, task.InputCommit = "frozen", head
	frozenTree, frozenBase, err := prepareDelegationWorkspace(ctx, data, task)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cmd := exec.Command("git", "-C", repo, "worktree", "remove", "--force", frozenTree)
		_ = cmd.Run()
	})
	frozen, err := os.ReadFile(filepath.Join(frozenTree, "source.txt"))
	if err != nil || frozenBase != head || string(frozen) != "original" || git("rev-parse", "HEAD") == head {
		t.Fatal("workflow step followed the caller's newer HEAD")
	}
	if err = os.WriteFile(filepath.Join(repo, "untracked.txt"), []byte("unsaved"), 0600); err != nil {
		t.Fatal(err)
	}
	task.ID = "dirty"
	if _, _, err = prepareDelegationWorkspace(ctx, data, task); err == nil {
		t.Fatal("dirty input was silently replaced by HEAD")
	}
}
func TestDelegationPiStopReapsAlreadyClosedConnectionOnce(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(executable, "-test.run=^TestDelegationProcessHelper$")
	cmd.Env = append(os.Environ(), "PIDECK_DELEGATION_TEST_HELPER=1")
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	c := &piClient{cmd: cmd, in: delegationWriteCloser{}, closed: true}
	var wg sync.WaitGroup
	for range 3 {
		wg.Go(c.stop)
	}
	wg.Wait()
	c.mu.Lock()
	exited := c.exited
	c.mu.Unlock()
	if exited == nil {
		t.Fatal("EOF skipped process wait")
	}
	select {
	case <-exited:
	case <-time.After(time.Second):
		t.Fatal("missing process exit receipt")
	}
}

type delegationWriteCloser struct{}

func (delegationWriteCloser) Write([]byte) (int, error) {
	return 0, errors.New("test pipe is not writable")
}
func (delegationWriteCloser) Close() error { return nil }
func TestDelegationProcessHelper(t *testing.T) {
	if os.Getenv("PIDECK_DELEGATION_TEST_HELPER") == "1" {
		os.Exit(0)
	}
}
