//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSessionRowsMarkACPAgentsAndHidePi(t *testing.T) {
	project := t.TempDir()
	built, screen := railFixture(t, project)
	waitProjects(t, screen, 1)
	presetDir := filepath.Join(built.st.dir, "acp")
	if err := os.MkdirAll(presetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(presetDir, "presets.json"), []byte(`{"presets":[{"id":"custom","name":"Custom Agent","command":"unused"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}

	markCount := len(acpPresets()) + 1 // ACP presets plus native Codex.
	var changing *session
	screen.Post(func() {
		ws := built.workspaceOf(project)
		var sessions []*session
		rows := []struct{ id, backend, preset string }{
			{"default-pi", "", ""},
			{"explicit-pi", "pi", ""},
			{"codex-server", "acp", codexNativeID},
			{"custom-acp", "acp", "custom"},
			{"missing-acp", "acp", "removed-agent"},
		}
		for _, preset := range acpPresets() {
			rows = append(rows, struct{ id, backend, preset string }{preset.ID, "acp", preset.ID})
		}
		for _, row := range rows {
			s := built.blankSession(row.id, ws, row.id)
			s.backend, s.acpPreset = row.backend, row.preset
			sessions = append(sessions, s)
			if row.id == "default-pi" {
				changing = s
			}
		}
		ws.Sessions.Set(sessions)
	})
	screen.WaitFor("id:project-more", 5*time.Second)
	screen.Press("id:project-more")
	screen.WaitUntil(5*time.Second, func() bool {
		return len(screen.Query("id:session-agent-mark")) == markCount &&
			screen.Exists("id:session-row >> text:Custom Agent") &&
			screen.Exists("id:session-row >> text:removed-agent")
	})
	// A known brand is its mark, not a badge with its name; a preset the
	// collection does not know keeps the name so the row stays identifiable.
	if got := len(screen.Query("id:session-agent-mark")); got != markCount {
		t.Fatalf("built-in ACP/native sessions show %d agent marks, want %d", got, markCount)
	}
	if got := len(screen.Query("id:session-agent")); got != 2 {
		t.Fatalf("sessions show %d agent names, want only the two unknown presets", got)
	}
	for _, name := range []string{"Claude Agent", "CodeBuddy", "Codex"} {
		if screen.Exists("id:session-row >> text:" + name) {
			t.Errorf("known agent %q still spends the row's width on its name", name)
		}
	}

	// Backend choices invalidate the session's existing UI revision; the
	// row must follow it even before a process has been started.
	screen.Post(func() {
		changing.backend, changing.acpPreset = "acp", "custom"
		changing.uiSeq.Update(func(v int) int { return v + 1 })
	})
	screen.WaitUntil(5*time.Second, func() bool {
		return len(screen.Query("id:session-row >> text:Custom Agent")) == 2
	})
	screen.Post(func() {
		changing.backend, changing.acpPreset = "", ""
		changing.uiSeq.Update(func(v int) int { return v + 1 })
	})
	screen.WaitUntil(5*time.Second, func() bool {
		return len(screen.Query("id:session-agent-mark")) == markCount && len(screen.Query("id:session-agent")) == 2
	})
}
