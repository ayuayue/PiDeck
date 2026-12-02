//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func startupSessionHome(t *testing.T) (home, first, second, file string) {
	t.Helper()
	home, first, second = t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	cfg := config{Version: configVersion, Theme: "light", ScanPi: false, AutoModelCatalog: false, PiExecutable: filepath.Join(home, "unused-pi"),
		Workspaces: []workspaceCfg{{Path: first, Expanded: true}, {Path: second, Expanded: true}},
		Tabs:       []string{"stored", "draft-only"}, LastSession: "stored", Titles: map[string]string{"stored": "Custom title"}}
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	st, err := newStore(home)
	if err != nil {
		t.Fatal(err)
	}
	writeSession(t, st.sessions, "stored.jsonl", searchSession("stored", first, "Disk title", "History survives startup"))
	file = filepath.Join(st.sessions, "stored.jsonl")
	for i, id := range []string{"stored", "draft-only"} {
		if err := st.saveSessionDraft(storedSessionDraft{ID: id, Root: first, Title: "Draft title", Text: "Unsent " + id}, uint64(i+1)); err != nil {
			t.Fatal(err)
		}
	}
	return
}

func TestStartupSessionScanKeepsUserChanges(t *testing.T) {
	for _, change := range []string{"new-session", "other-project", "project-removed", "settings", "title-changed", "title-cleared", "tabs-changed"} {
		t.Run(change, func(t *testing.T) {
			_, first, second, file := startupSessionHome(t)
			var a *app
			var original, other *workspace
			var fresh *session
			var loading bool
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newApp(cx)
				original, other = a.workspaceOf(first), a.workspaceOf(second)
				loading = a.projectHistoryLoading(original)
				switch change {
				case "new-session":
					fresh = a.blankSession("fresh", original, "Fresh session")
					fresh.agentClosed = true
					fresh.draft.Set("Fresh draft")
					original.Sessions.Set([]*session{fresh})
					a.selectSession(fresh)
				case "other-project":
					a.activeWS.Set(projectWireKey(other))
					a.trustProject(other)
				case "project-removed":
					a.workspaces.Set([]*workspace{other})
					a.activeWS.Set(projectWireKey(other))
				case "settings":
					a.activePane.Set("settings")
				case "title-changed":
					a.st.edit(func(c *config) { c.Titles["stored"] = "Updated while loading" })
					a.cfg = a.st.config()
				case "title-cleared":
					a.st.edit(func(c *config) { delete(c.Titles, "stored") })
					a.cfg = a.st.config()
				case "tabs-changed":
					fresh = a.blankSession("background", other, "Background session")
					fresh.agentClosed = true
					other.Sessions.Set([]*session{fresh})
					a.addTab(fresh.ID)
				}
				return core.View{Children: []core.Node{
					core.Text{ContentFunc: func() string {
						if a.startupLoading.Get() {
							return "pending"
						}
						return "ready"
					}},
					a.projectCount(original),
				}}
			}, nsgotest.Size(640, 360))
			t.Cleanup(sessionDraftWrites.Wait)
			t.Cleanup(configWrites.Wait)
			t.Cleanup(a.closeDiag)
			t.Cleanup(closeAllPi)
			if !loading {
				t.Fatal("startup history was reported as a known empty count before publication")
			}
			screen.WaitFor("text:ready", 5*time.Second)
			onNativeUI(t, screen, a, func() {
				a.reopenSavedTabs()
				if a.projectHistoryLoading(other) {
					t.Fatal("startup history stayed pending after publication")
				}
				if change == "project-removed" {
					if a.workspaceOf(first) != nil || a.byID["stored"] != nil || a.byID["draft-only"] != nil {
						t.Fatal("late startup history recreated a removed project or its sessions")
					}
					return
				}
				stored := a.byID["stored"]
				if a.workspaceOf(first) != original || stored == nil || stored.File != file || len(original.Sessions.GetUntracked()) < 2 {
					t.Fatal("startup scan replaced the project or lost its stored history")
				}
				switch change {
				case "new-session":
					if a.active() != fresh || fresh.draft.GetUntracked() != "Fresh draft" || original.Sessions.GetUntracked()[0] != fresh {
						t.Fatal("startup scan replaced or unfocused a freshly created session")
					}
				case "other-project":
					if a.activeID.GetUntracked() != "" || a.activeWS.GetUntracked() != projectWireKey(other) || !a.projectTrusted(other) {
						t.Fatalf("startup scan changed project selection or trust: active=%q sameProject=%t trusted=%t", a.activeID.GetUntracked(), a.activeWS.GetUntracked() == projectWireKey(other), a.projectTrusted(other))
					}
				case "settings":
					if a.activeID.GetUntracked() != "" || a.activePane.GetUntracked() != "settings" {
						t.Fatal("startup scan closed settings to activate an old session")
					}
				case "title-changed":
					if stored.title.GetUntracked() != "Updated while loading" {
						t.Fatal("startup scan restored an obsolete custom title")
					}
				case "title-cleared":
					if stored.title.GetUntracked() != "Disk title" {
						t.Fatalf("startup scan revived a removed custom title: %q", stored.title.GetUntracked())
					}
				case "tabs-changed":
					if a.activeID.GetUntracked() != "" || a.tabs.GetUntracked()[0] != fresh.ID {
						t.Fatal("startup scan selected or reordered a user's new background tab")
					}
				}
			})
		})
	}
}

func TestReopenSavedTabsRespectsPendingActive(t *testing.T) {
	for _, pending := range []bool{true, false} {
		t.Run(fmt.Sprint(pending), func(t *testing.T) {
			project := t.TempDir()
			a, screen := railFixture(t, project)
			var active, remaining string
			onNativeUI(t, screen, a, func() {
				ws := a.workspaceOf(project)
				s := a.blankSession("saved", ws, "Saved session")
				s.agentClosed = true
				ws.Sessions.Set([]*session{s})
				a.cfg.Tabs, a.cfg.LastSession = []string{s.ID}, s.ID
				a.activeID.Set("")
				a.pendingActive = ""
				if pending {
					a.pendingActive = s.ID
				}
				a.reopenSavedTabs()
				active, remaining = a.activeID.GetUntracked(), a.pendingActive
			})
			want := ""
			if pending {
				want = "saved"
			}
			if active != want || remaining != "" {
				t.Fatalf("saved tab ignored the pending restore intent: active=%q want=%q pending=%q", active, want, remaining)
			}
		})
	}
}

func TestStartupSessionScanRestoresSavedTabs(t *testing.T) {
	for _, kind := range []string{"no-last", "no-tabs", "acp-order"} {
		t.Run(kind, func(t *testing.T) {
			home, first, _, file := startupSessionHome(t)
			raw, err := os.ReadFile(filepath.Join(home, "config.json"))
			if err != nil {
				t.Fatal(err)
			}
			var cfg config
			if err := json.Unmarshal(raw, &cfg); err != nil {
				t.Fatal(err)
			}
			want := []string{"stored", "draft-only"}
			switch kind {
			case "no-last":
				cfg.LastSession = ""
			case "no-tabs":
				cfg.Tabs = nil
				want = []string{"stored"}
			case "acp-order":
				cfg.Tabs = []string{"known-acp", "stored", "draft-only"}
				want = slices.Clone(cfg.Tabs)
				dir := filepath.Join(home, "acp-sessions")
				if err := os.MkdirAll(dir, 0o700); err != nil {
					t.Fatal(err)
				}
				for _, id := range []string{"known-acp", "stored"} {
					raw, err := json.Marshal(acpArchive{ID: id, Cwd: first, Title: "Archived " + id, Preset: "claude"})
					if err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(filepath.Join(dir, archiveName(id)), raw, 0o600); err != nil {
						t.Fatal(err)
					}
				}
			}
			raw, err = json.Marshal(cfg)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
				t.Fatal(err)
			}
			var a *app
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newApp(cx)
				return core.Text{ContentFunc: func() string {
					if a.startupLoading.Get() {
						return "pending"
					}
					return "ready"
				}}
			}, nsgotest.Size(640, 360))
			t.Cleanup(sessionDraftWrites.Wait)
			t.Cleanup(configWrites.Wait)
			t.Cleanup(a.closeDiag)
			t.Cleanup(closeAllPi)
			screen.WaitFor("text:ready", 5*time.Second)
			onNativeUI(t, screen, a, func() {
				if !slices.Equal(a.tabs.GetUntracked(), want) || a.activeID.GetUntracked() != "stored" {
					t.Fatalf("saved tabs were not restored in order: tabs=%v want=%v active=%q", a.tabs.GetUntracked(), want, a.activeID.GetUntracked())
				}
				if s := a.byID["stored"]; s == nil || s.File != file || s.backend == "acp" {
					t.Fatalf("startup changed the stored transcript's authority: %+v", s)
				}
			})
		})
	}
}

func TestStartupSessionScanPublishesAfterBuild(t *testing.T) {
	_, _, _, file := startupSessionHome(t)
	var a *app
	var synchronous bool
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		synchronous = a.byID["stored"] != nil || a.byID["draft-only"] != nil
		return core.Text{ContentFunc: func() string {
			for _, ws := range a.workspaces.Get() {
				if len(ws.Sessions.Get()) > 0 {
					return "ready"
				}
			}
			return "pending"
		}}
	}, nsgotest.Size(640, 360))
	t.Cleanup(sessionDraftWrites.Wait)
	t.Cleanup(configWrites.Wait)
	t.Cleanup(a.closeDiag)
	t.Cleanup(closeAllPi)
	if synchronous {
		t.Fatal("startup registered stored or draft sessions before its background scan result")
	}
	screen.WaitFor("text:ready", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		s := a.byID["stored"]
		if s == nil || s.File != file || s.title.GetUntracked() != "Custom title" || s.draft.GetUntracked() != "Unsent stored" {
			t.Fatalf("stored history or its draft was lost: session=%+v", s)
		}
		if d := a.byID["draft-only"]; d == nil || d.File != "" || d.draft.GetUntracked() != "Unsent draft-only" {
			t.Fatalf("draft-only session was lost: %+v", d)
		}
		if a.activeID.GetUntracked() != "stored" || !a.warmOK || !slices.Equal(a.tabs.GetUntracked(), []string{"stored", "draft-only"}) {
			t.Fatalf("startup restoration changed: active=%q tabs=%v warm=%t", a.activeID.GetUntracked(), a.tabs.GetUntracked(), a.warmOK)
		}
	})
}
