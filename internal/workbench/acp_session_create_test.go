//go:build !js && !android && !ios

package workbench

import (
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
)

func acpDefaultSessionFixture(t *testing.T) (*app, *workspace, func() func()) {
	t.Helper()
	a, _, next := acpChoicesFixture(t)
	ws := &workspace{Path: t.TempDir(), ACPPreset: "missing",
		Sessions: core.NewSignalFunc[[]*session](a.cx, nil, nil)}
	a.workspaces = core.NewSignalFunc(a.cx, []*workspace{ws}, nil)
	a.activeWS = core.NewSignal(a.cx, projectWireKey(ws))
	a.activeID = core.NewSignal(a.cx, "")
	a.acpOpen = core.NewSignal(a.cx, false)
	a.byID = map[string]*session{}
	return a, ws, next
}

func TestACPDefaultSessionWaitsForPresetRead(t *testing.T) {
	a, _, next := acpDefaultSessionFixture(t)
	a.newACPSessionDefault()
	if a.acpOpen.GetUntracked() {
		t.Fatal("default preset lookup opened the picker before its background result")
	}
	complete := next()
	if a.acpOpen.GetUntracked() || len(a.byID) != 0 {
		t.Fatal("default preset lookup changed the graph before publishing its result")
	}
	complete()
	if !a.acpOpen.GetUntracked() || len(a.byID) != 0 {
		t.Fatal("missing default preset did not open the picker after publication")
	}
}

func TestACPDefaultSessionIgnoresStaleRead(t *testing.T) {
	for _, preset := range []string{"missing", "custom"} {
		for _, change := range []string{"project-changed", "default-changed", "project-removed"} {
			t.Run(preset+"/"+change, func(t *testing.T) {
				a, ws, next := acpDefaultSessionFixture(t)
				writeACPChoice(t, a, "Custom default")
				ws.ACPPreset = preset
				a.newACPSessionDefault()
				complete := next()
				switch change {
				case "project-changed":
					other := &workspace{Path: t.TempDir()}
					a.workspaces.Set([]*workspace{ws, other})
					a.activeWS.Set(projectWireKey(other))
				case "default-changed":
					ws.ACPPreset = "claude"
				case "project-removed":
					a.workspaces.Set(nil)
				}
				complete()
				if a.acpOpen.GetUntracked() || len(a.byID) != 0 || len(ws.Sessions.GetUntracked()) != 0 {
					t.Fatal("stale default preset lookup opened a picker or registered a session")
				}
			})
		}
	}
}

func TestACPDefaultSessionWithoutPresetShowsPicker(t *testing.T) {
	a, ws, _ := acpDefaultSessionFixture(t)
	ws.ACPPreset = ""
	a.newACPSessionDefault()
	if !a.acpOpen.GetUntracked() || len(a.byID) != 0 {
		t.Fatal("project without a default preset did not open the picker")
	}
}

func TestACPDefaultSessionCreatesCustomSession(t *testing.T) {
	project := t.TempDir()
	a, screen := railFixture(t, project)
	writeACPChoice(t, a, "Default command")
	onNativeUI(t, screen, a, func() {
		a.activeWorkspace().ACPPreset = "custom"
		a.newACPSessionDefault()
	})
	screen.WaitUntil(5*time.Second, func() bool {
		return screen.Exists(`text:"ACP · Default command"`)
	})
	onNativeUI(t, screen, a, func() {
		s := a.active()
		if s == nil || s.backend != "acp" || s.acpPreset != "custom" || s.WS != project || len(a.all) != 1 {
			t.Fatalf("default preset created session %+v; registered=%d", s, len(a.all))
		}
		if s.acp != nil || s.starting || s.readySig.GetUntracked() {
			t.Fatal("creating an empty ACP session started an external agent")
		}
	})
	shot(screen, "ui-audit/acp-default-session")
}
