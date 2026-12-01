//go:build !js && !android && !ios

package workbench

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
)

func acpChoicesFixture(t *testing.T) (*app, *core.Signal[bool], func() func()) {
	t.Helper()
	h, next := editorIOTestHost(t)
	a := &app{cx: h.cx, st: &store{dir: t.TempDir()},
		acpManager: core.NewSignalFunc(h.cx, acpManagerSnapshot{}, nil)}
	return a, core.NewSignal(h.cx, true), next
}

func writeACPChoice(t *testing.T, a *app, name string) {
	t.Helper()
	if err := a.saveACPPresets([]acpPreset{{ID: "custom", Name: name, Command: "unused-command"}}); err != nil {
		t.Fatal(err)
	}
}

func TestACPChoicesPublishOnPost(t *testing.T) {
	a, open, next := acpChoicesFixture(t)
	writeACPChoice(t, a, "First")
	choices := a.acpPresetChoices(a.cx, open.Get)
	if !choices.Loading() || len(acpPresetOptions(choices)) != 0 {
		t.Fatal("preset choices were available before the background read completed")
	}
	complete := next()
	if err := os.Remove(a.acpCustomFile()); err != nil {
		t.Fatal(err)
	}
	complete()
	if got := acpPresetChoice(choices, "custom"); got == nil || got.Name != "First" {
		t.Fatalf("published choice = %+v, want the captured file value", got)
	}
	if got := acpPresetChoice(choices, "claude"); got == nil || !got.Builtin {
		t.Fatalf("built-in choice = %+v", got)
	}
	if got := acpPresetChoice(choices, "missing"); got != nil {
		t.Fatalf("unknown preset resolved to %+v", got)
	}
}

func TestACPChoicesIgnorePreviousRequest(t *testing.T) {
	for _, mode := range []string{"close-reopen", "manager-refresh"} {
		t.Run(mode, func(t *testing.T) {
			a, open, next := acpChoicesFixture(t)
			writeACPChoice(t, a, "Old")
			choices := a.acpPresetChoices(a.cx, open.Get)
			old := next()
			writeACPChoice(t, a, "Latest")
			if mode == "close-reopen" {
				open.Set(false)
				old()
				if _, ok := choices.Get(); ok {
					t.Fatal("closed picker accepted a late read")
				}
				open.Set(true)
			} else {
				a.acpManager.Set(acpManagerSnapshot{checked: true})
			}
			latest := next()
			latest()
			old()
			if got := acpPresetChoice(choices, "custom"); got == nil || got.Name != "Latest" || choices.Loading() {
				t.Fatalf("old read replaced latest choices: preset=%+v loading=%t", got, choices.Loading())
			}
		})
	}
}

func TestACPChoicesRefreshHidesStaleOptions(t *testing.T) {
	a, open, next := acpChoicesFixture(t)
	writeACPChoice(t, a, "Old")
	choices := a.acpPresetChoices(a.cx, open.Get)
	next()()
	if len(acpPresetOptions(choices)) == 0 {
		t.Fatal("initial choices were not published")
	}
	writeACPChoice(t, a, "New")
	a.acpManager.Set(acpManagerSnapshot{checked: true})
	if !choices.Loading() || len(acpPresetOptions(choices)) != 0 {
		t.Fatal("old commands remained selectable while refreshing")
	}
	next()()
	if got := acpPresetChoice(choices, "custom"); got == nil || got.Name != "New" {
		t.Fatalf("refreshed choice = %+v", got)
	}
}

func TestACPChoicesClosedUntilNeeded(t *testing.T) {
	a, open, next := acpChoicesFixture(t)
	open.Set(false)
	choices := a.acpPresetChoices(a.cx, open.Get)
	if choices.State() != core.ResourceUnresolved {
		t.Fatalf("closed picker started a read: %v", choices.State())
	}
	writeACPChoice(t, a, "On open")
	open.Set(true)
	next()()
	if got := acpPresetChoice(choices, "custom"); got == nil || got.Name != "On open" {
		t.Fatalf("open picker did not read its current file: %+v", got)
	}
}

func TestACPChoicesBadFilesKeepBuiltins(t *testing.T) {
	a, open, next := acpChoicesFixture(t)
	if err := os.MkdirAll(a.acpDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(a.acpDir(), "bad.json"), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	choices := a.acpPresetChoices(a.cx, open.Get)
	next()()
	if got := acpPresetOptions(choices); len(got) != len(acpPresets()) || choices.Err() != nil {
		t.Fatalf("bad file affected built-ins: count=%d error=%v", len(got), choices.Err())
	}
}

func TestACPChoicesReadCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := readACPPresetChoices(ctx, t.TempDir(), core.ResourceInfo{}); err != context.Canceled {
		t.Fatalf("cancelled preset read returned %v", err)
	}
}
