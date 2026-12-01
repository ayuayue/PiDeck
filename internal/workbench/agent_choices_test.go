//go:build !js && !android && !ios

package workbench

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
)

func agentChoicesFixture(t *testing.T) (*app, *core.Signal[bool], func() func()) {
	t.Helper()
	h, next := editorIOTestHost(t)
	a := &app{cx: h.cx, st: &store{dir: t.TempDir()}, agentManageRev: core.NewSignal(h.cx, 0)}
	return a, core.NewSignal(h.cx, true), next
}

func writeAgentChoice(t *testing.T, a *app, name string) {
	t.Helper()
	if err := a.saveCustomAgents([]agentPersona{{ID: "custom", Name: name, Prompt: "Custom instructions"}}); err != nil {
		t.Fatal(err)
	}
}

func TestAgentChoicesPublishOnPost(t *testing.T) {
	a, open, next := agentChoicesFixture(t)
	writeAgentChoice(t, a, "First")
	choices := a.agentFileChoices(a.cx, open.Get)
	if !choices.Loading() || len(a.agentOptions(choices)) != 0 {
		t.Fatal("agent choices were available before the worker completed")
	}
	complete := next()
	if err := os.Remove(a.customAgentsFile()); err != nil {
		t.Fatal(err)
	}
	complete()
	if got := a.agentChoice(choices, "custom"); got == nil || got.Name != "First" {
		t.Fatalf("published agent = %+v, want captured value", got)
	}
	snapshot, _ := choices.Get()
	if !snapshot.custom["custom"] || snapshot.custom["review"] {
		t.Fatalf("custom ownership = %v", snapshot.custom)
	}
	if got := a.agentChoice(choices, "review"); got == nil || got.Icon == nil {
		t.Fatalf("built-in agent = %+v", got)
	}
	if got := a.agentChoice(choices, "missing"); got != nil {
		t.Fatalf("unknown agent = %+v", got)
	}
}

func TestAgentChoicesIgnorePreviousRequest(t *testing.T) {
	for _, mode := range []string{"close-reopen", "manager-refresh"} {
		t.Run(mode, func(t *testing.T) {
			a, open, next := agentChoicesFixture(t)
			writeAgentChoice(t, a, "Old")
			choices := a.agentFileChoices(a.cx, open.Get)
			old := next()
			writeAgentChoice(t, a, "Latest")
			if mode == "close-reopen" {
				open.Set(false)
				old()
				if _, ok := choices.Get(); ok {
					t.Fatal("closed picker accepted a late read")
				}
				open.Set(true)
			} else {
				a.bumpAgentRev()
			}
			next()()
			old()
			if got := a.agentChoice(choices, "custom"); got == nil || got.Name != "Latest" || choices.Loading() {
				t.Fatalf("old read replaced current agent: %+v loading=%t", got, choices.Loading())
			}
		})
	}
}

func TestAgentChoicesRefreshHidesStaleOptions(t *testing.T) {
	a, open, next := agentChoicesFixture(t)
	writeAgentChoice(t, a, "Old")
	choices := a.agentFileChoices(a.cx, open.Get)
	next()()
	writeAgentChoice(t, a, "New")
	a.bumpAgentRev()
	if !choices.Loading() || len(a.agentOptions(choices)) != 0 {
		t.Fatal("old instructions remained selectable during refresh")
	}
	if got := a.agentChoice(choices, "custom"); got == nil || got.Name != "Old" {
		t.Fatalf("name snapshot during refresh = %+v", got)
	}
	next()()
	if got := a.agentChoice(choices, "custom"); got == nil || got.Name != "New" {
		t.Fatalf("refreshed agent = %+v", got)
	}
}

func TestAgentChoicesClosedUntilNeeded(t *testing.T) {
	a, open, next := agentChoicesFixture(t)
	open.Set(false)
	choices := a.agentFileChoices(a.cx, open.Get)
	if choices.State() != core.ResourceUnresolved {
		t.Fatalf("closed picker started reading: %v", choices.State())
	}
	writeAgentChoice(t, a, "On open")
	open.Set(true)
	next()()
	if got := a.agentChoice(choices, "custom"); got == nil || got.Name != "On open" {
		t.Fatalf("reopened agent = %+v", got)
	}
}

func TestAgentChoicesBadFilesKeepBuiltins(t *testing.T) {
	a, open, next := agentChoicesFixture(t)
	if err := os.MkdirAll(a.agentsDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(a.customAgentsFile(), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Hand-authored arrays remain supported, but are not manager-owned.
	if err := os.WriteFile(filepath.Join(a.agentsDir(), "team.json"), []byte(`[{"id":"team","name":"Team","prompt":"Instructions"}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	choices := a.agentFileChoices(a.cx, open.Get)
	next()()
	snapshot, _ := choices.Get()
	if got := a.agentOptions(choices); len(got) != len(builtinAgents())+1 || choices.Err() != nil || len(snapshot.custom) != 0 {
		t.Fatalf("bad file affected choices: count=%d error=%v custom=%v", len(got), choices.Err(), snapshot.custom)
	}
}

func TestAgentChoicesUseCurrentPlugins(t *testing.T) {
	a, open, next := agentChoicesFixture(t)
	contribution := func(name, prompt string, disabled bool) []plugin {
		return []plugin{{ID: "team", Name: "Team", Disabled: disabled,
			Contributes: pluginContrib{Agents: []agentPersona{{ID: "writer", Name: name, Prompt: prompt}}}}}
	}
	a.plugins = core.NewSignalFunc(a.cx, contribution("Old", "Old instructions", false), nil)
	choices := a.agentFileChoices(a.cx, open.Get)
	complete := next()
	a.plugins.Set(contribution("Current", "Current instructions", false))
	complete()
	if got := a.agentChoice(choices, "team:writer"); got == nil || got.Name != "Current" || got.Plugin != "Team" || got.Prompt != "Current instructions" {
		t.Fatalf("file read captured stale plugin state: %+v", got)
	}
	a.plugins.Set(contribution("Current", "Current instructions", true))
	if got := a.agentChoice(choices, "team:writer"); got != nil {
		t.Fatalf("disabled plugin still available: %+v", got)
	}
	if got := a.agentOptions(choices); len(got) != len(builtinAgents()) {
		t.Fatalf("plugin update changed file choices: %+v", got)
	}
}

func TestAgentChoicesReadCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := readAgentChoices(ctx, t.TempDir(), core.ResourceInfo{}); err != context.Canceled {
		t.Fatalf("cancelled read returned %v", err)
	}
}
