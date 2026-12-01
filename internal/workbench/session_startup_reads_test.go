//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestStartupArchiveAndDraftReadsPublishTogether(t *testing.T) {
	home, first, _, file := startupSessionHome(t)
	arch := acpArchive{ID: "archived", Cwd: first, Title: "Archived conversation", Preset: "custom", ACPSessionID: "archived-thread",
		Permissions: map[string]string{"read": "allow_always"}, Turns: []turn{{Prompt: "Archived prompt"}}}
	raw, err := json.Marshal(arch)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(home, "acp-sessions")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, archiveName(arch.ID)), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	var a *app
	var readInBuilder bool
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		readInBuilder = len(a.draftsAtStart) != 0 || a.byID[arch.ID] != nil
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
	if readInBuilder {
		t.Fatal("startup read drafts or registered an archive before the background result")
	}
	screen.WaitFor("text:ready", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		stored, draft, archived := a.byID["stored"], a.byID["draft-only"], a.byID[arch.ID]
		if stored == nil || stored.File != file || stored.draft.GetUntracked() != "Unsent stored" ||
			draft == nil || draft.draft.GetUntracked() != "Unsent draft-only" {
			t.Fatal("startup lost the stored file or either draft after publication")
		}
		if archived == nil || archived.backend != "acp" || archived.acpPreset != arch.Preset || archived.acpSID != arch.ACPSessionID ||
			!archived.loaded.GetUntracked() || len(archived.turns.GetUntracked()) != 1 || archived.acpPerm["read"] != "allow_always" {
			t.Fatal("startup did not publish the complete prepared archive")
		}
	})
}

func TestReadACPArchivesSkipsInvalidEntries(t *testing.T) {
	dir := t.TempDir()
	valid := `{"id":"valid","cwd":"fixture-project","title":"Valid archive"}`
	for name, content := range map[string]string{
		"valid.JSON":      valid,
		"ignored.txt":     valid,
		"broken.json":     `{`,
		"no-id.json":      `{"cwd":"fixture-project"}`,
		"no-project.json": `{"id":"missing-project"}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "directory.json"), 0o700); err != nil {
		t.Fatal(err)
	}
	archives := readACPArchives(dir)
	if len(archives) != 1 || archives[0].ID != "valid" || archives[0].Title != "Valid archive" {
		t.Fatalf("invalid archive entries blocked or polluted valid history: %+v", archives)
	}
	if _, ok := readACPArchiveFile(filepath.Join(dir, "missing.json")); ok {
		t.Fatal("missing archive was accepted")
	}
}

func TestPreparedACPArchiveSurvivesSourceRemoval(t *testing.T) {
	project := t.TempDir()
	arch := acpArchive{ID: "prepared", Cwd: project, Title: "Prepared archive", Preset: "custom", Turns: []turn{{Prompt: "Prepared prompt"}}}
	dir := t.TempDir()
	raw, err := json.Marshal(arch)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, archiveName(arch.ID))
	if err := os.WriteFile(file, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	archives := readACPArchives(dir)
	if len(archives) != 1 {
		t.Fatal("archive reader did not prepare the valid record")
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	a, screen := railFixture(t, project)
	screen.WaitUntil(5*time.Second, func() bool { return !a.startupLoading.GetUntracked() })
	onNativeUI(t, screen, a, func() {
		s := a.restoreACPArchive(archives[0])
		if s == nil || s.backend != "acp" || s.acpPreset != "custom" || !s.loaded.GetUntracked() || len(s.turns.GetUntracked()) != 1 {
			t.Error("publication reread the removed file or lost the prepared archive")
		}
		if duplicate := a.restoreACPArchive(archives[0]); duplicate != s {
			t.Error("repeated publication replaced the registered session")
		}
		unknown := archives[0]
		unknown.ID, unknown.Cwd = "unknown-project", filepath.Join(project, "not-open")
		if a.restoreACPArchive(unknown) != nil || a.byID[unknown.ID] != nil {
			t.Error("prepared archive recreated an unknown project")
		}
	})
}
