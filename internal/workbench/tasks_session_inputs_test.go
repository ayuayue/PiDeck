//go:build !js && !android && !ios

package workbench

import (
	"os"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestTaskSessionUsesPreparedFiles(t *testing.T) {
	for _, backend := range []string{"pi", "acp"} {
		t.Run(backend, func(t *testing.T) {
			reader := &app{st: &store{dir: t.TempDir()}}
			writeACPChoice(t, reader, "Prepared backend")
			writeAgentChoice(t, reader, "Prepared agent")
			preset := acpPresetIn(readACPPresetList(reader.acpDir()), "custom")
			agents := readAgentList(reader.agentsDir())
			if err := os.Remove(reader.acpCustomFile()); err != nil {
				t.Fatal(err)
			}
			if err := os.Remove(reader.customAgentsFile()); err != nil {
				t.Fatal(err)
			}
			project := t.TempDir()
			var created *session
			var err error
			nsgotest.Start(t, func(cx *core.Scope) core.Node {
				ws := &workspace{Path: project, Target: localTarget,
					Sessions: core.NewSignalFunc[[]*session](cx, nil, nil)}
				a := &app{cx: cx, byID: map[string]*session{},
					workspaces: core.NewSignalFunc(cx, []*workspace{ws}, nil)}
				a.cfg.TrustedProjects = []string{trustKey(ws)}
				created, err = a.taskSession(scheduledTask{Name: "Prepared task", Project: project,
					Backend: backend, ACPPreset: "custom", Persona: "custom"}, preset, agents)
				return core.View{}
			})
			if err != nil || created == nil {
				t.Fatalf("prepared task could not create its session after files changed: session=%v error=%v", created, err)
			}
			if created.backend != backend || created.personaID != "custom" {
				t.Fatalf("session ignored prepared inputs: backend=%q persona=%q", created.backend, created.personaID)
			}
			if backend == "acp" && created.acpPreset != "custom" {
				t.Fatalf("session preset=%q, want custom", created.acpPreset)
			}
		})
	}
}

func TestTaskSessionUsesCurrentPluginAgents(t *testing.T) {
	for _, disabled := range []bool{false, true} {
		name := "enabled"
		if disabled {
			name = "disabled"
		}
		t.Run(name, func(t *testing.T) {
			project := t.TempDir()
			var created *session
			var err error
			nsgotest.Start(t, func(cx *core.Scope) core.Node {
				ws := &workspace{Path: project, Target: localTarget,
					Sessions: core.NewSignalFunc[[]*session](cx, nil, nil)}
				var p plugin
				p.ID, p.Name, p.Disabled = "kit", "Kit", disabled
				p.Contributes.Agents = []agentPersona{{ID: "helper", Name: "Helper", Prompt: "Instructions"}}
				a := &app{cx: cx, byID: map[string]*session{},
					workspaces: core.NewSignalFunc(cx, []*workspace{ws}, nil),
					plugins:    core.NewSignalFunc(cx, []plugin{p}, nil)}
				a.cfg.TrustedProjects = []string{trustKey(ws)}
				created, err = a.taskSession(scheduledTask{Name: "Plugin task", Project: project,
					Backend: "pi", Persona: "kit:helper"}, nil, builtinAgents())
				return core.View{}
			})
			want := "kit:helper"
			if disabled {
				want = ""
			}
			if err != nil || created == nil || created.personaID != want {
				t.Fatalf("%s plugin: session=%v error=%v, want persona %q", name, created, err, want)
			}
		})
	}
}

func TestTaskSessionRechecksProjectAfterRead(t *testing.T) {
	for _, change := range []string{"removed", "untrusted"} {
		t.Run(change, func(t *testing.T) {
			project := t.TempDir()
			var a *app
			var ws *workspace
			var created *session
			var err error
			nsgotest.Start(t, func(cx *core.Scope) core.Node {
				ws = &workspace{Path: project, Target: localTarget,
					Sessions: core.NewSignalFunc[[]*session](cx, nil, nil)}
				a = &app{cx: cx, byID: map[string]*session{},
					workspaces: core.NewSignalFunc(cx, []*workspace{ws}, nil)}
				a.cfg.TrustedProjects = []string{trustKey(ws)}
				preset := acpPresetIn(acpPresets(), "claude")
				if change == "removed" {
					a.workspaces.Set(nil)
				} else {
					a.cfg.TrustedProjects = nil
				}
				created, err = a.taskSession(scheduledTask{Name: "Rejected", Project: project,
					Backend: "acp", ACPPreset: "claude"}, preset, nil)
				return core.View{}
			})
			if err == nil || created != nil || len(a.byID) != 0 || len(a.all) != 0 || len(ws.Sessions.GetUntracked()) != 0 {
				t.Fatalf("%s project registered a task session: session=%v error=%v registered=%d", change, created, err, len(a.byID))
			}
		})
	}
}
