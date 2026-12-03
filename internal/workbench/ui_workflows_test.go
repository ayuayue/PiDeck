//go:build !js && !android && !ios

package workbench

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"

	"example.com/pideck/internal/orchestration"
)

func TestDesktopWorkflowStartsFromRailAndKeepsHistory(t *testing.T) {
	installCodexFixture(t)
	t.Setenv("PIDECK_FAKE_ACP", "1")
	t.Setenv("PIDECK_FAKE_ACP_UI", "1")
	t.Setenv("PIDECK_FAKE_ACP_PERMISSION", "1")
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	dir, repo := t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", dir)
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	file := filepath.Join(repo, "source.txt")
	if err := os.WriteFile(file, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"init"}, {"add", "source.txt"}, {"-c", "user.name=PiDeck Test", "-c", "user.email=test@example.invalid", "commit", "-m", "base"}} {
		if out, err := exec.Command("git", append([]string{"-C", repo}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	presets := filepath.Join(dir, "acp")
	if err := os.MkdirAll(presets, 0700); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(map[string]any{"presets": []acpPreset{{ID: "workflow-test", Name: "Workflow Test",
		Command: os.Args[0], Args: []string{"-test.run=^TestFakeACPAgent$"}}}})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(presets, "workflow-test.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	raw, err = json.Marshal(config{Version: configVersion, Workspaces: []workspaceCfg{{Path: repo, Name: "Workflow Project"}}, SidebarOpen: true})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "config.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(configWrites.Wait)
	t.Cleanup(acpArchiveWrites.Wait)
	t.Cleanup(sessionDraftWrites.Wait)
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		return a.view()
	}, nsgotest.Size(1080, 750), nsgotest.Idiom(core.IdiomDesktop))
	t.Cleanup(a.closeDiag)
	t.Cleanup(a.orchestration.close)
	screen.Press("id:rail-more")
	screen.Press("id:rail-workflows")
	screen.WaitFor("id:workflows-pane", 5*time.Second)
	screen.Press("id:workflow-new")
	screen.Type("id:workflow-prompt", "Summarize source.txt")
	screen.WaitFor("text:先在应用里信任这个项目。", 5*time.Second)
	if screen.Enabled("id:workflow-start") {
		t.Fatal("an untrusted workspace can start a workflow")
	}
	screen.Post(func() { a.trustProject(a.workspaceOf(repo)) })
	screen.WaitUntil(5*time.Second, func() bool { return screen.Enabled("id:workflow-start") })
	screen.Press("id:pane-tab-close-workflows")
	screen.Press("id:rail-workflows")
	screen.WaitFor("id:workflow-start", 5*time.Second)
	if !screen.Enabled("id:workflow-start") {
		t.Fatal("closing the tab discarded the workflow draft")
	}
	if err := os.WriteFile(file, []byte("dirty"), 0600); err != nil {
		t.Fatal(err)
	}
	screen.Press("id:workflow-start")
	screen.WaitFor("text:/clean Git checkout/", 10*time.Second)
	if err := os.WriteFile(file, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, selector := range []string{"workflow-reviewer-1", "workflow-reviewer-2", "workflow-summary"} {
		screen.ScrollIntoView("id:" + selector)
		screen.Press("id:" + selector)
		option := "role:option ACP · Workflow Test"
		if selector == "workflow-reviewer-1" {
			option = "role:option Codex App Server"
		}
		screen.WaitFor(option, 5*time.Second)
		screen.ScrollIntoView(option)
		screen.Press(option)
	}
	screen.Press("id:workflow-start")
	screen.WaitFor("id:workflow-run-detail", 15*time.Second)
	screen.WaitFor("id:workflow-open-review-1", 15*time.Second)
	ref := a.workflows.run.GetUntracked()
	if ref.owner != desktopWorkflowOwner || ref.id == "" {
		t.Fatalf("desktop workflow ref = %+v", ref)
	}
	engine, store, err := a.orchestration.open()
	if err != nil {
		t.Fatal(err)
	}
	screen.WaitUntil(15*time.Second, func() bool {
		status, err := engine.WorkflowStatus(context.Background(), ref.owner, ref.id)
		if err != nil || len(status.Tasks) == 0 {
			return false
		}
		native := status.Tasks[0]
		if native.State.Terminal() && (native.State != orchestration.Completed || !native.Configuration.Confirmed) {
			t.Fatalf("native reviewer did not complete: %s %s", native.State, native.Error)
		}
		return native.State == orchestration.Completed
	})
	screen.Press("id:workflow-cancel-run")
	screen.WaitFor("text:并行评审 · 已取消", 15*time.Second)
	screen.Press("id:workflow-back-history")
	screen.WaitFor("id:workflow-run-"+ref.id, 10*time.Second)
	screen.Press("id:workflow-run-" + ref.id)
	screen.WaitFor("text:并行评审 · 已取消", 10*time.Second)
	runs, err := store.RecentWorkflows(context.Background(), repo, 50)
	if err != nil || len(runs) != 1 || runs[0].ID != ref.id || runs[0].State != orchestration.Cancelled {
		t.Fatalf("expected one persistent cancelled workflow, got %+v, err=%v", runs, err)
	}
}
