//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/nsgotest"
)

func searchArchiveFixture(t *testing.T) (*app, *nsgotest.App, searchHit) {
	t.Helper()
	first, second := t.TempDir(), t.TempDir()
	a, screen := railFixture(t, first, second)
	screen.WaitUntil(5*time.Second, func() bool { return !a.startupLoading.GetUntracked() })
	arch := acpArchive{ID: "archive-choice", Cwd: first, Title: "Prepared archive", Preset: "unused", Turns: []turn{{Prompt: "Archived prompt"}}}
	raw, err := json.Marshal(arch)
	if err != nil {
		t.Fatal(err)
	}
	dir := a.acpArchiveDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, archiveName(arch.ID))
	if err := os.WriteFile(file, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	return a, screen, searchHit{ID: arch.ID, Cwd: first, File: file, Title: arch.Title, InTitle: true}
}

func TestSearchArchiveOpensAfterBackgroundRead(t *testing.T) {
	a, screen, hit := searchArchiveFixture(t)
	var synchronous bool
	onNativeUI(t, screen, a, func() {
		result := &searchResult{query: "archive", hits: []searchHit{hit}}
		a.searchIndexed = true
		a.searchText.Set(result.query)
		a.searchResults.Set(result)
		a.searchOpen.Set(true)
		a.chooseSearchHit(result, hit)
		synchronous = a.byID[hit.ID] != nil
	})
	if synchronous {
		t.Fatal("search registered an ACP archive before its background read completed")
	}
	screen.WaitUntil(5*time.Second, func() bool { return a.activeID.GetUntracked() == hit.ID })
	onNativeUI(t, screen, a, func() {
		s := a.byID[hit.ID]
		if s == nil || s.backend != "acp" || !s.loaded.GetUntracked() || len(s.turns.GetUntracked()) != 1 || a.searchOpen.GetUntracked() {
			t.Error("search did not open the complete prepared archive and close the palette")
		}
	})
}

func TestSearchArchiveCanRestoreUnopenedProject(t *testing.T) {
	a, screen, hit := searchArchiveFixture(t)
	hit.Cwd = t.TempDir()
	arch := acpArchive{ID: hit.ID, Cwd: hit.Cwd, Title: hit.Title, Preset: "unused", Turns: []turn{{Prompt: "Archived prompt"}}}
	raw, err := json.Marshal(arch)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(hit.File, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	onNativeUI(t, screen, a, func() {
		result := &searchResult{query: "archive", hits: []searchHit{hit}}
		a.searchText.Set(result.query)
		a.searchResults.Set(result)
		a.chooseSearchHit(result, hit)
	})
	screen.WaitUntil(5*time.Second, func() bool { return a.searchCancel == nil })
	onNativeUI(t, screen, a, func() {
		s := a.byID[hit.ID]
		if s == nil || s.backend != "acp" || a.activeID.GetUntracked() != hit.ID || a.workspaceOf(hit.Cwd) == nil {
			t.Error("search reclassified an unopened project's ACP archive as pi history")
		}
	})
}

func TestSearchArchiveRejectsChangedIdentity(t *testing.T) {
	for _, change := range []string{"id", "project"} {
		t.Run(change, func(t *testing.T) {
			a, screen, hit := searchArchiveFixture(t)
			arch := acpArchive{ID: hit.ID, Cwd: hit.Cwd, Title: hit.Title}
			if change == "id" {
				arch.ID = "different-archive"
			} else {
				arch.Cwd = a.workspaces.GetUntracked()[1].Path
			}
			raw, err := json.Marshal(arch)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(hit.File, raw, 0o600); err != nil {
				t.Fatal(err)
			}
			var active, project string
			onNativeUI(t, screen, a, func() {
				active, project = a.activeID.GetUntracked(), a.activeWS.GetUntracked()
				result := &searchResult{query: "archive", hits: []searchHit{hit}}
				a.searchText.Set(result.query)
				a.searchResults.Set(result)
				a.chooseSearchHit(result, hit)
			})
			screen.WaitUntil(5*time.Second, func() bool { return a.searchCancel == nil })
			onNativeUI(t, screen, a, func() {
				if a.byID[hit.ID] != nil || a.byID[arch.ID] != nil || a.activeID.GetUntracked() != active || a.activeWS.GetUntracked() != project {
					t.Error("search opened a different archive identity than the selected result")
				}
			})
		})
	}
}

func TestSearchArchiveReadIgnoresLaterNavigation(t *testing.T) {
	for _, change := range []string{"other-project", "settings", "other-session", "project-removed", "new-search"} {
		t.Run(change, func(t *testing.T) {
			a, screen, hit := searchArchiveFixture(t)
			var active, project, pane string
			var searchOpen bool
			onNativeUI(t, screen, a, func() {
				result := &searchResult{query: "archive", hits: []searchHit{hit}}
				a.searchIndexed = true
				a.searchText.Set(result.query)
				a.searchResults.Set(result)
				a.searchOpen.Set(true)
				a.chooseSearchHit(result, hit)
				switch change {
				case "other-project":
					a.activeWS.Set(projectWireKey(a.workspaces.GetUntracked()[1]))
				case "settings":
					a.activePane.Set("settings")
				case "other-session":
					ws := a.workspaceOf(hit.Cwd)
					s := a.blankSession("new-current", ws, "Current session")
					s.agentClosed = true
					ws.Sessions.Update(func(list []*session) []*session { return append(list, s) })
					a.selectSession(s)
				case "project-removed":
					a.removeWorkspaceNow(a.workspaceOf(hit.Cwd))
				case "new-search":
					a.openSearch()
				}
				active, project, pane = a.activeID.GetUntracked(), a.activeWS.GetUntracked(), a.activePane.GetUntracked()
				searchOpen = a.searchOpen.GetUntracked()
			})
			screen.WaitUntil(5*time.Second, func() bool { return a.searchCancel == nil })
			onNativeUI(t, screen, a, func() {
				if a.byID[hit.ID] != nil || a.activeID.GetUntracked() != active || a.activeWS.GetUntracked() != project ||
					a.activePane.GetUntracked() != pane || a.searchOpen.GetUntracked() != searchOpen {
					t.Error("late archive read changed navigation or registered the abandoned result")
				}
				if change == "project-removed" && a.workspaceOf(hit.Cwd) != nil {
					t.Error("late archive read recreated the removed project")
				}
			})
		})
	}
}

func TestSearchArchiveReadPreservesOtherOpenPaths(t *testing.T) {
	for _, kind := range []string{"pi-file", "registered", "missing-archive"} {
		t.Run(kind, func(t *testing.T) {
			a, screen, hit := searchArchiveFixture(t)
			if kind == "pi-file" {
				hit.File = filepath.Join(a.st.sessions, "choice.jsonl")
				if err := os.WriteFile(hit.File, []byte(searchSession(hit.ID, hit.Cwd, hit.Title, "Pi history")), 0o600); err != nil {
					t.Fatal(err)
				}
			} else if err := os.Remove(hit.File); err != nil {
				t.Fatal(err)
			}
			var existing *session
			var immediate bool
			onNativeUI(t, screen, a, func() {
				if kind == "registered" {
					existing = a.blankSession(hit.ID, a.workspaceOf(hit.Cwd), "Current session")
					existing.agentClosed = true
					existing.loaded.Set(true)
					existing.draft.Set("Current draft")
				}
				result := &searchResult{query: "archive", hits: []searchHit{hit}}
				a.searchText.Set(result.query)
				a.searchResults.Set(result)
				a.searchOpen.Set(true)
				a.chooseSearchHit(result, hit)
				immediate = a.activeID.GetUntracked() == hit.ID
			})
			if kind != "missing-archive" && !immediate {
				t.Error("registered or pi-file result unnecessarily waited for archive I/O")
			}
			screen.WaitUntil(5*time.Second, func() bool { return a.activeID.GetUntracked() == hit.ID })
			onNativeUI(t, screen, a, func() {
				s := a.byID[hit.ID]
				if s == nil || s.backend == "acp" || (kind != "registered" && s.File != hit.File) {
					t.Error("archive migration changed the existing pi-file fallback")
				}
				if kind == "registered" && (s != existing || s.draft.GetUntracked() != "Current draft") {
					t.Error("search replaced an existing session or its draft")
				}
			})
		})
	}
}
