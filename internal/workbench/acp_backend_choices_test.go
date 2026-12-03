//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestACPBackendChoiceUsesPublishedPreset(t *testing.T) {
	files := &app{st: &store{dir: t.TempDir()}}
	writeACPChoice(t, files, "Published choice")
	var a *app
	var s *session
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, byID: map[string]*session{}, toaster: ui.NewToaster(cx),
			acpManager: core.NewSignalFunc(cx, acpManagerSnapshot{}, nil),
			workspaces: core.NewSignalFunc(cx, []*workspace(nil), nil)}
		s = a.makeSession(sessionMeta{ID: "backend-choice"}, target{})
		a.st = files.st
		return core.View{Style: core.Style{Padding: core.All(24)}, Children: []core.Node{a.composerBackendPicker(s)}}
	}, nsgotest.Size(600, 480), nsgotest.Idiom(core.IdiomDesktop))
	screen.Press("id:backend-picker")
	screen.WaitUntil(5*time.Second, func() bool {
		return len(screen.Query("role:dialog >> label:Published choice")) > 0
	})
	screen.ScrollIntoView("role:dialog >> label:Published choice")
	if err := os.Remove(a.acpCustomFile()); err != nil {
		t.Fatal(err)
	}
	screen.Press("role:dialog >> label:Published choice")
	screen.WaitForGone("role:dialog", 5*time.Second)
	if s.backend != "acp" || s.acpPreset != "custom" || s.readySig.GetUntracked() {
		t.Fatalf("published selection: backend=%q preset=%q ready=%t, want acp/custom without starting a process",
			s.backend, s.acpPreset, s.readySig.GetUntracked())
	}
	screen.Screenshot("ui-audit/acp-backend-published-choice")
}

func TestNativeCodexBackendAvailability(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	executable := "codex"
	if runtime.GOOS == "windows" {
		// Windows also reads the registered PATH; a unique extension keeps
		// the developer's installed Codex out of this detection fixture.
		t.Setenv("PATHEXT", ".pideck-test")
		executable += ".pideck-test"
	}
	files := &app{st: &store{dir: t.TempDir()}}
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, st: files.st, byID: map[string]*session{}, toaster: ui.NewToaster(cx),
			acpManager: core.NewSignalFunc(cx, acpManagerSnapshot{}, nil),
			workspaces: core.NewSignalFunc(cx, []*workspace(nil), nil)}
		s := a.makeSession(sessionMeta{ID: "codex-availability"}, target{})
		return core.View{Style: core.Style{Padding: core.All(24)}, Children: []core.Node{a.composerBackendPicker(s)}}
	}, nsgotest.Size(600, 480), nsgotest.Idiom(core.IdiomDesktop))
	open := func() {
		screen.Press("id:backend-picker")
		screen.WaitFor("role:dialog >> label:Claude Agent", 5*time.Second)
	}
	open()
	if len(screen.Query("role:dialog >> label:Codex")) != 0 {
		t.Fatal("native Codex is offered without a detected CLI")
	}
	screen.Press("id:backend-picker")
	path := filepath.Join(dir, executable)
	if err := os.WriteFile(path, []byte("detection only"), 0o700); err != nil {
		t.Fatal(err)
	}
	open()
	screen.WaitFor("role:dialog >> label:Codex", 5*time.Second)
	screen.WaitFor(`role:dialog >> text:"Codex"`, 5*time.Second)
	screen.Press("role:dialog >> label:Codex")
	screen.WaitForGone("role:dialog", 5*time.Second)
	screen.WaitFor(`id:backend-picker >> text:"Codex"`, 5*time.Second)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	open()
	screen.WaitForGone("role:dialog >> label:Codex", 5*time.Second)
}

func TestRemoteOptionsPresetSnapshot(t *testing.T) {
	for _, tc := range []struct {
		name, preset, contents, wantName string
		locked                           bool
	}{
		{"pi", "", `[{"id":"custom","name":"Remote custom","command":"local-agent","args":["--stdio"]}]`, "pi", false},
		{"custom", "custom", `[{"id":"custom","name":"Remote custom","command":"local-agent","args":["--stdio"]}]`, "Remote custom", true},
		{"builtin-override", "claude", `[{"id":"claude","name":"Overridden Claude","command":"local-claude"}]`, "Overridden Claude", false},
		{"unknown", "missing", `[]`, "", false},
		{"broken", "claude", `{broken`, "Claude Agent", false},
		{"missing-file", "claude", "", "Claude Agent", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, serve := remoteReadsFixture(t)
			s := a.makeSession(sessionMeta{ID: "options"}, target{})
			s.readySig.Set(true) // Inspect options without starting an external CLI.
			s.model.Set(modelInfo{ID: "model", Name: "Model", Provider: "local", Reasoning: true})
			s.models.Set([]modelInfo{s.model.GetUntracked()})
			s.thinking.Set("high")
			s.levels.Set([]string{"low", "high"})
			if tc.preset != "" {
				s.backend, s.acpPreset = "acp", tc.preset
			}
			if tc.locked {
				s.turns.Set([]turn{{ID: "existing"}})
			}
			if err := os.MkdirAll(a.acpDir(), 0o755); err != nil {
				t.Fatal(err)
			}
			if tc.contents != "" {
				if err := os.WriteFile(a.acpCustomFile(), []byte(tc.contents), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			rec := httptest.NewRecorder()
			serve(func() { (&remoteHost{app: a}).sessionOptions(rec, s.ID) })
			if rec.Code != http.StatusOK {
				t.Fatalf("options = %d: %s", rec.Code, rec.Body.String())
			}
			var got remotewire.Options
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			backend := "pi"
			if tc.preset != "" {
				backend = "acp:" + tc.preset
			}
			if got.Backend != backend || got.BackendName != tc.wantName || got.BackendLocked != tc.locked || !got.Ready {
				t.Fatalf("backend options = %q/%q locked=%t ready=%t, want %q/%q locked=%t ready=true",
					got.Backend, got.BackendName, got.BackendLocked, got.Ready, backend, tc.wantName, tc.locked)
			}
			if got.Model != "model" || got.Provider != "local" || got.Thinking != "high" || len(got.Models) != 1 ||
				got.Models[0].ID != "model" || !got.Models[0].Reasoning || !reflect.DeepEqual(got.Levels, []string{"low", "high"}) {
				t.Fatalf("model options changed: %+v", got)
			}
			want := []remotewire.Backend{{ID: "pi", Name: "pi", Detail: "本机 pi 会话"}}
			for _, p := range readACPPresetList(a.acpDir()) {
				want = append(want, remotewire.Backend{ID: "acp:" + p.ID, Name: p.Name,
					Detail: p.Command})
				if len(p.Args) > 0 {
					want[len(want)-1].Detail += " " + strings.Join(p.Args, " ")
				}
			}
			if !reflect.DeepEqual(got.Backends, want) {
				t.Fatalf("backend choices = %+v, want %+v", got.Backends, want)
			}
		})
	}
}

func TestRemoteOptionsDraftToolsRefresh(t *testing.T) {
	a, serve := remoteReadsFixture(t)
	s := a.makeSession(sessionMeta{ID: "options"}, target{})
	s.readySig.Set(true)
	a.cfg.ToolModels = map[string]toolModelCfg{
		"prompt": {Provider: "local"}, "predict": {Provider: "local", Model: "other"},
	}
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	for _, tc := range []struct {
		name, contents string
		want           []string
	}{
		{"provider-default", `{"providers":{"local":{"models":[{"id":"model"}]}}}`, []string{"prompt"}},
		{"explicit-model", `{"providers":{"local":{"models":[{"id":"model"},{"id":"other"}]}}}`, []string{"prompt", "predict"}},
		{"removed-provider", `{"providers":{}}`, nil},
		{"broken", `{broken`, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := os.WriteFile(filepath.Join(dir, "models.json"), []byte(tc.contents), 0o600); err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			serve(func() { (&remoteHost{app: a}).sessionOptions(rec, s.ID) })
			var got remotewire.Options
			if rec.Code != http.StatusOK {
				t.Fatalf("options = %d: %s", rec.Code, rec.Body.String())
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got.Tools, tc.want) {
				t.Fatalf("draft tools = %v, want %v", got.Tools, tc.want)
			}
		})
	}
}

func TestRemoteOptionsMissingSession(t *testing.T) {
	a, serve := remoteReadsFixture(t)
	rec := httptest.NewRecorder()
	serve(func() { (&remoteHost{app: a}).sessionOptions(rec, "missing") })
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing session = %d: %s", rec.Code, rec.Body.String())
	}
}
