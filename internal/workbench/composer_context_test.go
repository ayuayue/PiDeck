//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestComposerProjectLocksAfterFirstMessage(t *testing.T) {
	a, screen, first, _ := startFileProjectApp(t)
	screen.Press("id:project-chip")
	screen.WaitFor("role:option Second", 5*time.Second)
	// The first message can arrive while the picker is still open.
	screen.Post(func() {
		a.active().turns.Set([]turn{{ID: "first", Status: chat.Completed}})
	})
	screen.Settle()
	if screen.Enabled("id:project-chip") {
		t.Error("an existing conversation still offers project switching after its reply ends")
	}
	if screen.Exists("role:option Second") {
		t.Error("the project picker remained open after the conversation started")
	}
	screen.Post(func() {
		if a.activeWorkspace().Path != first || a.active().WS != first {
			t.Error("locking the picker changed the session or active project")
		}
	})
	screen.Settle()
}

func TestComposerProjectLocksWhileHistoryLoads(t *testing.T) {
	a, screen, _, _ := startFileProjectApp(t)
	screen.Post(func() { a.active().loaded.Set(false) })
	screen.Settle()
	if screen.Enabled("id:project-chip") {
		t.Error("project switching is available before history is known")
	}
	screen.Post(func() { a.active().loaded.Set(true) })
	screen.Settle()
	if !screen.Enabled("id:project-chip") {
		t.Error("a loaded, empty session cannot open its project picker")
	}
}

func TestComposerProjectSwitchMovesUnstartedSession(t *testing.T) {
	a, screen, first, second := startFileProjectApp(t)
	// A new session normally starts in its project's list; mirror that so
	// the move can be checked in both directions.
	screen.Post(func() { a.workspaceOf(first).Sessions.Set([]*session{a.active()}) })
	screen.Settle()
	screen.Press("id:project-chip")
	screen.WaitFor("role:option Second", 5*time.Second)
	screen.Press("role:option Second")
	screen.WaitForGone("role:option Second", 5*time.Second)
	var moved, active string
	var inFirst, inSecond bool
	screen.Post(func() {
		s := a.active()
		if s != nil {
			moved = s.WS
			if ws := a.workspaceFor(s.Target, s.WS); ws != nil {
				moved = ws.Path
			}
			in := func(ws *workspace) bool {
				pinned, rest := a.projectSessions(ws)
				for _, other := range append(pinned, rest...) {
					if other == s {
						return true
					}
				}
				return false
			}
			inFirst, inSecond = in(a.workspaceOf(first)), in(a.workspaceOf(second))
		}
		if ws := a.activeWorkspace(); ws != nil {
			active = ws.Path
		}
	})
	screen.Settle()
	if moved != second {
		t.Fatalf("session moved to %q, want %q", moved, second)
	}
	if active != second {
		t.Fatalf("active project = %q, want %q", active, second)
	}
	if inFirst || !inSecond {
		t.Fatalf("the rail still groups the session under the wrong project: first=%t second=%t", inFirst, inSecond)
	}

	// Once the conversation starts, the directory is fixed.
	screen.Post(func() { a.active().turns.Set([]turn{{ID: "first", Status: chat.Completed}}) })
	screen.Settle()
	if screen.Enabled("id:project-chip") {
		t.Fatal("project switching is still available after the conversation started")
	}
	screen.Post(func() { a.setSessionProject(a.active(), a.workspaceOf(first)) })
	screen.Settle()
	screen.Post(func() { moved = a.active().WS })
	screen.Settle()
	if moved != second {
		t.Fatalf("a started session moved to %q", moved)
	}
}

func startComposerGitApp(t *testing.T, dir string) (*app, *nsgotest.App, *session) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	disabled := false
	raw, err := json.Marshal(config{Version: configVersion, Theme: "light", TelemetryEnabled: &disabled,
		Workspaces: []workspaceCfg{{Path: dir, Name: "project-with-a-very-long-directory-name"}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	var a *app
	var s *session
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		ws := a.workspaceOf(dir)
		s = a.blankSession("composer-context", ws, "上下文")
		a.activeID.Set(s.ID)
		a.activeWS.Set(projectWireKey(ws))
		var editor core.Ref
		return core.View{TestID: "composer-context-surface", Style: core.Style{FlexGrow: 1, MinHeight: core.Pt(0), Padding: core.All(16)}, Children: []core.Node{
			core.Show{When: a.drawer.Get, Then: a.gitHeader},
			a.gitNewBranchDialog(),
			core.View{Style: ui.FillRest},
			a.composer(s, &editor, func() core.Points { return 600 }),
		}}
	}, nsgotest.Size(760, 600))
	t.Cleanup(configWrites.Wait)
	t.Cleanup(sessionDraftWrites.Wait)
	t.Cleanup(a.closeDiag)
	screen.WaitFor("id:composer-git-branch", 20*time.Second)
	return a, screen, s
}

func TestComposerBranchSwitchWithoutDrawer(t *testing.T) {
	dir, run := gitFixture(t)
	feature := "feature/a-long-branch-name-that-must-not-overflow-the-composer-footer"
	run("branch", feature)
	a, screen, s := startComposerGitApp(t, dir)
	if screen.Exists("id:git-branch") {
		t.Fatal("the test unexpectedly opened the Git drawer")
	}
	screen.Post(func() { s.turns.Set([]turn{{ID: "first", Status: chat.Completed}}) })
	screen.Settle()
	if screen.Enabled("id:project-chip") || screen.Enabled("id:backend-picker") {
		t.Error("an existing conversation still offers directory or backend switching")
	}
	screen.Press("id:composer-git-branch")
	screen.WaitFor("role:option "+feature, 10*time.Second)
	screen.Press("role:option " + feature)
	screen.WaitForGone("role:option "+feature, 5*time.Second)
	screen.WaitUntil(15*time.Second, func() bool {
		return strings.Contains(screen.Find("id:composer-git-branch").Props.Label, feature)
	})
	if got := strings.TrimSpace(run("branch", "--show-current")); got != feature {
		t.Fatalf("checkout selected %q, want %q", got, feature)
	}
	for _, width := range []int{760, 480, 320} {
		screen.Resize(core.Points(width), 600)
		screen.Settle()
		footer := screen.Find("id:composer-footer").Bounds()
		surface := screen.Find("id:composer-context-surface").Bounds()
		if footer.Origin.X < surface.Origin.X+16-1 || footer.Origin.X+footer.Size.Width > surface.Origin.X+surface.Size.Width-16+1 {
			t.Errorf("%dpx: footer %+v outside the surface's inner padding %+v", width, footer, surface)
		}
		for _, id := range []string{"project-chip", "composer-git-branch", "backend-picker", "composer-metrics"} {
			b := screen.Find("id:" + id).Bounds()
			if b.Origin.X < footer.Origin.X-1 || b.Origin.X+b.Size.Width > footer.Origin.X+footer.Size.Width+1 ||
				b.Origin.Y+b.Size.Height > footer.Origin.Y+footer.Size.Height+1 {
				t.Errorf("%dpx: %s bounds %+v outside footer %+v", width, id, b, footer)
			}
		}
		if nsgotest.Target() != "" {
			shot(screen, fmt.Sprintf("composer-context-%d", width))
		}
	}
	// External Git actions update the same footer projection on its status poll.
	run("checkout", "main")
	screen.Post(func() { a.git.poll() })
	screen.WaitUntil(10*time.Second, func() bool {
		return strings.HasSuffix(screen.Find("id:composer-git-branch").Props.Label, " · main")
	})
	// Display detached HEAD rather than a stale branch, and hide non-repositories.
	run("checkout", "--detach", "HEAD")
	screen.Post(func() { a.git.poll() })
	screen.WaitUntil(10*time.Second, func() bool {
		return strings.Contains(screen.Find("id:composer-git-branch").Props.Label, "HEAD · ")
	})
	screen.Post(func() { a.git.state.Set(gitState{Checked: true, NotRepo: true}) })
	screen.WaitForGone("id:composer-git-branch", 5*time.Second)
}

func TestComposerBranchMenuDoesNotOpenDrawerMenu(t *testing.T) {
	dir, run := gitFixture(t)
	run("branch", "feature")
	a, screen, _ := startComposerGitApp(t, dir)
	screen.Post(func() { a.drawer.Set(true) })
	screen.WaitFor("id:git-branch", 5*time.Second)
	screen.Press("id:composer-git-branch")
	screen.WaitFor("role:option feature", 10*time.Second)
	if len(screen.Query("role:option feature")) != 1 {
		t.Fatal("opening the footer menu also opened the drawer's menu")
	}
	screen.Key("escape")
	screen.WaitForGone("role:option feature", 5*time.Second)
	screen.Press("id:git-branch")
	screen.WaitFor("role:option feature", 10*time.Second)
	screen.Press("role:option feature")
	screen.WaitForGone("role:option feature", 5*time.Second)
	screen.WaitUntil(15*time.Second, func() bool {
		return strings.HasSuffix(screen.Find("id:composer-git-branch").Props.Label, " · feature")
	})
}

func TestComposerBranchCheckoutKeepsConflictingChanges(t *testing.T) {
	dir, run := gitFixture(t)
	run("branch", "older", "HEAD~1")
	const draft = "local work must stay intact\n"
	if err := os.WriteFile(filepath.Join(dir, "note.txt"), []byte(draft), 0o600); err != nil {
		t.Fatal(err)
	}
	a, screen, _ := startComposerGitApp(t, dir)
	screen.Press("id:composer-git-branch")
	screen.WaitFor("role:option older", 10*time.Second)
	screen.Press("role:option older")
	screen.WaitUntil(15*time.Second, func() bool {
		failed := false
		screen.Post(func() { failed = a.git.err.GetUntracked() != "" && a.git.busy.GetUntracked() == "" })
		screen.Settle()
		return failed
	})
	if got := strings.TrimSpace(run("branch", "--show-current")); got != "main" {
		t.Fatalf("failed checkout changed branch to %q", got)
	}
	got, err := os.ReadFile(filepath.Join(dir, "note.txt"))
	if err != nil || string(got) != draft {
		t.Fatalf("failed checkout changed local work: %q, %v", got, err)
	}
}
