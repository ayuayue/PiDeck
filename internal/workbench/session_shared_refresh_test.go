//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestManualRefreshFindsCopiedParents(t *testing.T) {
	for _, action := range []string{"projects", "manager"} {
		t.Run(action, func(t *testing.T) {
			screen, a, project, dir := startProjectApp(t, func(project string) string { return project })
			ws := a.workspaceOf(project)
			original := a.byID["a"]
			onNativeUI(t, screen, a, func() {
				a.cfg.ScanPi = false
				original.agentClosed = true
				original.draft.Set("Unsent draft")
				a.tabs.Set([]string{original.ID})
				a.activeID.Set(original.ID)
			})
			oldParent := filepath.Join(t.TempDir(), "2026-11-01T10-00-00-000Z_parent.jsonl")
			at := time.Date(2026, time.November, 1, 10, 0, 0, 0, time.UTC)
			nestSession(t, dir, "child", project, "Child session", oldParent, at.Add(time.Second))
			nestSession(t, dir, "parent", project, "Copied parent", "", at)
			onNativeUI(t, screen, a, func() {
				if action == "projects" {
					a.refreshAllProjects()
				} else {
					a.sessionManager.workspace.Set(ws)
					a.refreshManagedSessions()
				}
			})
			screen.WaitUntil(10*time.Second, func() bool {
				return len(ws.Sessions.GetUntracked()) == 3 && !ws.PiLoading.GetUntracked()
			})
			onNativeUI(t, screen, a, func() {
				if a.byID["a"] != original || original.draft.GetUntracked() != "Unsent draft" || a.activeID.GetUntracked() != original.ID || !slices.Equal(a.tabs.GetUntracked(), []string{original.ID}) {
					t.Fatal("refresh replaced an open session, draft, selection, or tabs")
				}
				if len(ws.Pi.GetUntracked()) != 0 || a.byID["parent"].External || a.byID["child"].External {
					t.Fatal("shared sessions were published as external history")
				}
				parents := sessionParents(ws.Sessions.GetUntracked(), nil, nil)
				if parents["child"] != "parent" {
					t.Fatalf("copied parent relationship = %q, want parent", parents["child"])
				}
			})
			screen.WaitFor("text:Copied parent", 5*time.Second)
			if len(screen.Query("text:Child session")) != 0 {
				t.Fatal("the child stayed flattened after its parent was refreshed")
			}
		})
	}
}

func TestSharedSessionRefreshPreservesLiveMetadata(t *testing.T) {
	screen, a, project, _ := startProjectApp(t, func(project string) string { return project })
	ws := a.workspaceOf(project)
	onNativeUI(t, screen, a, func() {
		s := a.byID["a"]
		s.title.Set("Live title")
		s.Parent = "live-parent"
		s.runningSig.Set(true)
		meta := sessionMeta{ID: s.ID, Cwd: project, File: s.File, Title: "Disk title", Parent: "disk-parent", Updated: s.updated.GetUntracked().Add(time.Minute)}
		a.setPiSessions(map[string][]sessionMeta{pathKey(project): {meta}})
		if s.title.GetUntracked() != "Live title" || s.Parent != "live-parent" {
			t.Fatal("disk refresh overwrote metadata owned by the running turn")
		}
		s.runningSig.Set(false)
		a.cfg.Titles[s.ID] = "Custom title"
		a.setPiSessions(map[string][]sessionMeta{pathKey(project): {meta}})
		if s.title.GetUntracked() != "Custom title" || s.Parent != "disk-parent" || !s.updated.GetUntracked().Equal(meta.Updated) {
			t.Fatal("idle shared session metadata was not refreshed with the current custom title")
		}
		if ws.Sessions.GetUntracked()[0] != s {
			t.Fatal("metadata refresh replaced the stored session object")
		}
	})
}

func TestProjectScanOwnsSharedDirectory(t *testing.T) {
	shared, external, project := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", shared)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	if err := os.MkdirAll(filepath.Join(project, ".pi"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(project, ".pi", "settings.json"), []byte(`{"sessionDir":`+jsonString(external)+`}`), 0o644); err != nil {
		t.Fatal(err)
	}
	writeSession(t, shared, "shared.jsonl", piSessionFile("shared", project))
	writeSession(t, external, "external.jsonl", piSessionFile("external", project))
	writeSession(t, external, "shared-copy.jsonl", strings.ReplaceAll(piSessionFile("shared", project), "2026-11-01", "2026-11-02"))
	st, err := newStoreWithSessions(t.TempDir(), shared)
	if err != nil {
		t.Fatal(err)
	}
	for _, scanPi := range []bool{false, true} {
		metas := st.scanProjectSessions([]string{project}, scanPi, func(cwd string) bool { return pathKey(cwd) == pathKey(project) })
		want := 1
		if scanPi {
			want = 2
		}
		if len(metas) != want {
			t.Fatalf("scanPi=%t: sessions = %d, want %d", scanPi, len(metas), want)
		}
		for _, meta := range metas {
			if meta.ID == "shared" && (meta.External || meta.File != filepath.Join(shared, "shared.jsonl")) {
				t.Fatal("a newer external copy displaced the writable shared session")
			}
			if meta.ID == "external" && !meta.External {
				t.Fatal("a custom session directory lost external-history protection")
			}
		}
	}
}
