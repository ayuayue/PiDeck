//go:build !js && !android && !ios

package workbench

import (
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
)

func TestPersonaACPReadsPresetsBeforeCreation(t *testing.T) {
	for _, preset := range []string{"custom", "missing", ""} {
		name := preset
		if name == "" {
			name = "no-default"
		}
		t.Run(name, func(t *testing.T) {
			project := t.TempDir()
			a, screen := railFixture(t, project)
			writeACPChoice(t, a, "Persona command")
			p := builtinAgents()[0]
			var createdSynchronously bool
			onNativeUI(t, screen, a, func() {
				a.activeWorkspace().ACPPreset = preset
				a.agentBackend.Set("acp")
				a.newPersonaSession(p)
				createdSynchronously = len(a.all) != 0
			})
			if createdSynchronously {
				t.Fatal("agent session was created before the background preset result")
			}
			screen.WaitUntil(5*time.Second, func() bool {
				s := a.active()
				return s != nil && s.personaID == p.ID
			})
			onNativeUI(t, screen, a, func() {
				s := a.active()
				want := "custom"
				if preset != "custom" {
					want = acpPresets()[0].ID
				}
				if s.backend != "acp" || s.acpPreset != want || s.WS != project || s.title.GetUntracked() != p.Name || len(a.all) != 1 {
					t.Fatalf("agent session=%+v, want ACP preset %q and agent %q", s, want, p.ID)
				}
				if s.acp != nil || s.starting || s.readySig.GetUntracked() {
					t.Fatal("creating an agent session started an external agent")
				}
				cfg := a.st.config()
				if cfg.SessionPersonas[s.ID] != p.ID || cfg.Titles[s.ID] != p.Name {
					t.Fatal("agent binding or title was not persisted")
				}
			})
		})
	}
}

func TestPersonaACPIgnoresStalePresetResult(t *testing.T) {
	for _, preset := range []string{"custom", "missing"} {
		for _, change := range []string{"project-changed", "project-removed", "default-changed", "backend-changed", "apply-changed"} {
			t.Run(preset+"/"+change, func(t *testing.T) {
				a, ws, next := acpDefaultSessionFixture(t)
				writeACPChoice(t, a, "Persona command")
				ws.ACPPreset = preset
				a.agentApply = core.NewSignal(a.cx, false)
				a.agentBackend = core.NewSignal(a.cx, "acp")
				a.newPersonaSession(builtinAgents()[0])
				complete := next()
				if len(a.byID) != 0 {
					t.Fatal("agent session changed the graph before publication")
				}
				switch change {
				case "project-changed":
					other := &workspace{Path: t.TempDir()}
					a.workspaces.Set([]*workspace{ws, other})
					a.activeWS.Set(projectWireKey(other))
				case "project-removed":
					a.workspaces.Set(nil)
				case "default-changed":
					ws.ACPPreset = "claude"
				case "backend-changed":
					a.agentBackend.Set("pi")
				case "apply-changed":
					a.agentApply.Set(true)
				}
				complete()
				if len(a.byID) != 0 || len(ws.Sessions.GetUntracked()) != 0 {
					t.Fatal("stale preset result registered an agent session")
				}
			})
		}
	}
}
