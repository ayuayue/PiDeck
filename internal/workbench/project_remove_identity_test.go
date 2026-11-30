//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
)

func TestProjectRemoveIdentifiesAndSubmitsSelectedTargets(t *testing.T) {
	built, screen := desktopDialogFixture(t)
	path := t.TempDir()
	projectFile := filepath.Join(path, "keep.txt")
	sessionFile := filepath.Join(built.st.sessions, "keep-session.jsonl")
	for _, file := range []string{projectFile, sessionFile} {
		if err := os.WriteFile(file, []byte("keep this fixture data"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	var projects []*workspace
	for _, target := range []target{localTarget, {Kind: targetSSH, Host: "audit-one.invalid"},
		{Kind: targetSSH, Host: "audit-two.invalid"}, {Kind: targetWSL, Distro: "AuditUbuntu"}} {
		projects = append(projects, &workspace{Path: path, Name: "Shared project", Target: target})
	}
	onNativeUI(t, screen, built, func() {
		for _, ws := range projects {
			ws.Expanded = core.NewSignal(built.cx, false)
			ws.Sessions = core.NewSignalFunc(built.cx, []*session(nil), nil)
		}
		built.workspaces.Set(projects)
		built.st.edit(func(c *config) {
			c.Workspaces = nil
			for _, ws := range projects {
				c.Workspaces = append(c.Workspaces, workspaceCfg{Path: ws.Path, Name: ws.Name, Target: ws.Target.key()})
			}
		})
		built.projectRemoveOpen.Set(true)
	})
	screen.WaitFor("id:project-remove-dialog", 5*time.Second)
	if !screen.Find("id:project-remove-submit").Props.Disabled {
		t.Fatal("empty selection can be submitted")
	}
	for _, ws := range projects {
		row := "id:project-remove-row-" + trustKey(ws)
		name := screen.Query(row + " >> text:Shared project")
		if len(name) != 1 || name[0].Bounds().Size.Width <= 0 || name[0].Bounds().Size.Height <= 0 {
			t.Errorf("project name is not visible for %q", trustKey(ws))
		}
		detail := apptext.T("本机") + " · " + path
		if ws.Target.remote() {
			detail = ws.Target.label() + " · " + path
		}
		if len(screen.Query(row+" >> text:"+detail)) != 1 {
			t.Errorf("target and path are not visible for %q: want %q", trustKey(ws), detail)
		}
		choice := screen.Query("role:checkbox " + ws.label() + " · " + detail)
		if len(choice) != 1 {
			t.Errorf("checkbox does not identify the full project target %q", trustKey(ws))
		}
	}
	if t.Failed() {
		t.FailNow()
	}
	choice := func(ws *workspace) string {
		return "id:project-remove-row-" + trustKey(ws) + " >> id:project-remove-choice"
	}
	// Pressing visible row content selects its own project, including a
	// different SSH host at exactly the same path and with the same name.
	screen.Press("id:project-remove-row-" + trustKey(projects[2]) + " >> text:Shared project")
	screen.Press(choice(projects[3]))
	for i, ws := range projects {
		if got, want := screen.Find(choice(ws)).Props.Checked, i >= 2; got != want {
			t.Fatalf("selection for %q=%t, want %t", trustKey(ws), got, want)
		}
	}
	onNativeUI(t, screen, built, func() {
		reordered := slices.Clone(projects)
		slices.Reverse(reordered)
		built.workspaces.Set(reordered)
	})
	for i, ws := range projects {
		if got, want := screen.Find(choice(ws)).Props.Checked, i >= 2; got != want {
			t.Fatalf("reordering changed selection for %q=%t, want %t", trustKey(ws), got, want)
		}
	}
	screen.Press("id:project-remove-submit")
	screen.WaitForGone("id:project-remove-dialog", 5*time.Second)
	remaining := built.workspaces.GetUntracked()
	if len(remaining) != 2 || !slices.Contains(remaining, projects[0]) || !slices.Contains(remaining, projects[1]) {
		t.Fatalf("submission removed the wrong targets: %+v", remaining)
	}
	raw, err := os.ReadFile(built.st.path)
	if err != nil {
		t.Fatal(err)
	}
	var stored config
	if err := json.Unmarshal(raw, &stored); err != nil {
		t.Fatal(err)
	}
	if len(stored.Workspaces) != 2 {
		t.Fatalf("stored %d projects, want 2", len(stored.Workspaces))
	}
	for _, ws := range stored.Workspaces {
		if ws.Path != path || (ws.Target != localTarget.key() && ws.Target != projects[1].Target.key()) {
			t.Fatalf("submission kept the wrong stored project: %+v", ws)
		}
	}
	for _, file := range []string{projectFile, sessionFile} {
		raw, err := os.ReadFile(file)
		if err != nil || string(raw) != "keep this fixture data" {
			t.Fatalf("removing a project changed fixture data: %s: %q, %v", file, raw, err)
		}
	}
}
