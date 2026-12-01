//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func turnPromptFixture(t *testing.T) (*app, *session, func() func()) {
	t.Helper()
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	h, next := editorIOTestHost(t)
	a := &app{cx: h.cx, byID: map[string]*session{},
		workspaces: core.NewSignalFunc(h.cx, []*workspace(nil), nil),
		plugins:    core.NewSignalFunc(h.cx, []plugin(nil), nil),
		activeID:   core.NewSignal(h.cx, "prompt"),
		askSeq:     core.NewSignal(h.cx, 0)}
	// Set the store after construction: this fixture does not persist drafts.
	s := a.makeSession(sessionMeta{ID: "prompt", Title: "Existing"}, target{})
	a.st = &store{dir: t.TempDir()}
	s.starting = true // hold the real startup; tests release its queued prompt
	return a, s, next
}

func TestTurnPromptReadsAgentOffUI(t *testing.T) {
	a, s, next := turnPromptFixture(t)
	writeAgentChoice(t, a, "Original")
	s.personaID = "custom"
	images := []remotewire.Image{{MimeType: "image/png", Data: []byte("picture")}}
	a.submitTurn(s, "question", images, false)
	if !s.busyNow() || len(s.turns.GetUntracked()) != 1 || len(s.waiters) != 0 {
		t.Fatalf("before the worker: busy=%v turns=%d startup waiters=%d, want one reserved turn without dispatch", s.busyNow(), len(s.turns.GetUntracked()), len(s.waiters))
	}
	publish := next()
	if err := os.Remove(a.customAgentsFile()); err != nil {
		t.Fatal(err)
	}
	// Neither a later persona selection nor another active tab owns this read.
	s.personaID = "review"
	a.activeID.Set("another-tab")
	publish()
	ts := s.turns.GetUntracked()
	want := personaPrompt("Custom instructions", "question")
	if ts[0].sourcePrompt != want || ts[0].Prompt != "question" || len(ts[0].Images) != 1 || len(s.waiters) != 1 {
		t.Fatalf("published turn=%+v waiters=%d, want captured prompt %q and original attachments", ts[0], len(s.waiters), want)
	}
	// Startup consumes the published string without reading the removed file.
	commands := queueRPCFixture(t, a, s, nil, nil)
	s.starting = false
	waiter := s.waiters[0]
	s.waiters = nil
	waiter()
	// The fixture posts its queue event after retaining the wire command.
	next()()
	wire := commands()
	if len(wire) != 1 || wire[0]["type"] != "prompt" || wire[0]["message"] != want {
		t.Fatalf("wire = %+v, want one prompt with captured persona", wire)
	}
	if imgs, ok := wire[0]["images"].([]any); !ok || len(imgs) != 1 {
		t.Fatalf("wire images = %+v, want one image", wire[0]["images"])
	}
}

func TestTurnPromptSnapshotsPluginInstructions(t *testing.T) {
	a, s, next := turnPromptFixture(t)
	var p plugin
	p.ID, p.Name = "kit", "Kit"
	p.Contributes.Agents = []agentPersona{{ID: "helper", Name: "Helper", Prompt: "Original plugin instructions"}}
	a.plugins.Set([]plugin{p})
	s.personaID = "kit:helper"
	a.submitTurn(s, "question", nil, false)
	p.Disabled = true
	a.plugins.Set([]plugin{p})
	next()()
	if got := s.turns.GetUntracked()[0].sourcePrompt; got != personaPrompt("Original plugin instructions", "question") {
		t.Fatalf("prompt=%q, want the plugin instructions captured at submit", got)
	}
}

func TestTurnPromptMissingAgentFallsBack(t *testing.T) {
	for _, broken := range []bool{false, true} {
		t.Run(map[bool]string{false: "missing", true: "broken"}[broken], func(t *testing.T) {
			a, s, next := turnPromptFixture(t)
			if broken {
				if err := os.MkdirAll(a.agentsDir(), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(a.customAgentsFile(), []byte("broken json"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			s.personaID = "missing"
			a.submitTurn(s, "question", nil, false)
			next()()
			if got := s.turns.GetUntracked()[0].sourcePrompt; got != "question" || len(s.waiters) != 1 {
				t.Fatalf("prompt=%q waiters=%d, want original prompt after a missing agent", got, len(s.waiters))
			}
		})
	}
}

func TestTurnPromptRejectsDuplicateWhileReading(t *testing.T) {
	a, s, next := turnPromptFixture(t)
	s.personaID = "review"
	a.submitTurn(s, "first", nil, false)
	a.submitTurn(s, "duplicate", nil, false)
	if ts := s.turns.GetUntracked(); len(ts) != 1 || ts[0].Prompt != "first" {
		t.Fatalf("duplicate submit created turns %+v", ts)
	}
	next()()
	if len(s.waiters) != 1 {
		t.Fatalf("startup waiters=%d, want exactly one prompt", len(s.waiters))
	}
}

func TestTurnPromptStopPreventsLateDispatch(t *testing.T) {
	for _, backend := range []string{"pi", "acp"} {
		for _, stage := range []string{"reading", "starting"} {
			t.Run(backend+"/"+stage, func(t *testing.T) {
				a, s, next := turnPromptFixture(t)
				s.personaID = "review"
				a.submitTurn(s, "stopped", nil, false)
				publish := next()
				if stage == "starting" {
					publish()
				}
				// Both backends can be stopped before a client is available.
				s.backend = backend
				a.stop(s)
				if s.busyNow() || s.turns.GetUntracked()[0].Status != chat.Cancelled {
					t.Fatalf("stop left busy=%v status=%v", s.busyNow(), s.turns.GetUntracked()[0].Status)
				}
				s.backend = "pi"
				s.personaID = ""
				a.submitTurn(s, "replacement", nil, false)
				if stage == "reading" {
					publish()
				}
				commands := queueRPCFixture(t, a, s, nil, nil)
				s.starting = false
				waiters := s.waiters
				s.waiters = nil
				for _, fn := range waiters {
					fn()
				}
				next()()
				if wire := commands(); len(wire) != 1 || wire[0]["message"] != "replacement" {
					t.Fatalf("wire=%+v, stopped prompt must not reach the engine", wire)
				}
				ts := s.turns.GetUntracked()
				if len(ts) != 2 || ts[0].Status != chat.Cancelled || !ts[1].running() || ts[1].sourcePrompt != "replacement" {
					t.Fatalf("late callback changed turns: %+v", ts)
				}
			})
		}
	}
}

func TestTurnPromptIgnoresRetiredSession(t *testing.T) {
	for _, reason := range []string{"removed", "replaced", "cancelled"} {
		t.Run(reason, func(t *testing.T) {
			a, s, next := turnPromptFixture(t)
			s.personaID = "review"
			a.submitTurn(s, "old", nil, false)
			publish := next()
			switch reason {
			case "removed":
				delete(a.byID, s.ID)
			case "replaced":
				a.byID[s.ID] = &session{ID: s.ID}
			case "cancelled":
				a.cancelPiTurn(s)
			}
			publish()
			if len(s.waiters) != 0 || s.engine != nil {
				t.Fatalf("retired session dispatched: waiters=%d engine=%p", len(s.waiters), s.engine)
			}
		})
	}
}

func TestTurnPromptHistoryKeepsPreparingTurn(t *testing.T) {
	for _, stage := range []string{"reading", "starting"} {
		t.Run(stage, func(t *testing.T) {
			a, s, next := turnPromptFixture(t)
			s.personaID = "review"
			a.submitTurn(s, "new question", nil, false)
			publish := next()
			if stage == "starting" {
				publish()
			}
			commands := queueRPCFixture(t, a, s, nil, nil)
			s.starting = false
			s.readySig.Set(true)
			s.loaded.Set(true)
			a.historyFromPi(s, []turn{{ID: "older", Prompt: "earlier question", Status: chat.Completed}}, nil)
			if ts := s.turns.GetUntracked(); len(ts) != 2 || ts[0].ID != "older" || ts[1].Prompt != "new question" || !ts[1].running() {
				t.Fatalf("history replaced the pending prompt: %+v", ts)
			}
			if stage == "reading" {
				publish()
			}
			next()()
			want := personaPrompt(builtinAgents()[0].Prompt, "new question")
			if wire := commands(); len(wire) != 1 || wire[0]["type"] != "prompt" || wire[0]["message"] != want {
				t.Fatalf("wire = %+v, want one prompt after the earlier history", wire)
			}
		})
	}
}

func TestTurnPromptStopClearsPendingSteers(t *testing.T) {
	for _, ready := range []bool{false, true} {
		t.Run(map[bool]string{false: "startup", true: "ready"}[ready], func(t *testing.T) {
			a, s, next := turnPromptFixture(t)
			s.personaID = "review"
			a.submitTurn(s, "stopped", nil, false)
			publish := next()
			var commands func() []map[string]any
			if ready {
				commands = queueRPCFixture(t, a, s, nil, nil)
				s.starting = false
			}
			a.enqueueSteer(s, newQueuedMessage(a.cx.Now(), "also stopped", nil))
			a.stop(s)
			if len(s.waiters) != 0 {
				t.Fatalf("stop kept %d startup waiters, including a queued steer", len(s.waiters))
			}
			publish()
			for s.queueWorking() {
				next()()
			}
			if s.busyNow() || len(s.steering.GetUntracked()) != 0 {
				t.Fatalf("stop left busy=%v steering=%+v", s.busyNow(), s.steering.GetUntracked())
			}
			if ready {
				wire := commands()
				if len(wire) != 2 || wire[0]["type"] != "steer" || wire[1]["type"] != "clear_queue" {
					t.Fatalf("wire=%+v, want only the earlier steer and clearing it", wire)
				}
			}
		})
	}
}

func TestTurnPromptPlanReadsExtensionOffUI(t *testing.T) {
	for _, marker := range []bool{false, true} {
		t.Run(map[bool]string{false: "fallback", true: "extension"}[marker], func(t *testing.T) {
			a, s, next := turnPromptFixture(t)
			a.dataDir = t.TempDir()
			path := filepath.Join(a.dataDir, "extensions", "pi-deck-plan-mode.ts")
			if marker {
				if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte("// fixture"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			s.personaID = "review"
			s.agentMode.Set(modeGoal)
			a.submitTurn(s, "question", nil, true)
			if len(s.waiters) != 0 {
				t.Fatal("plan dispatched before the file worker published")
			}
			publish := next()
			if marker {
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
			}
			publish()
			base := personaPrompt(builtinAgents()[0].Prompt, "question")
			want := planPrompt(base)
			if marker {
				want = piPlanModeMarker + "\n" + base
			}
			want = strings.TrimSpace(strings.TrimPrefix(goalPrompt(want), piPlanModeMarker))
			ts := s.turns.GetUntracked()
			if ts[0].sourcePrompt != want || !ts[0].Plan || !ts[0].Goal || s.goalRounds != 1 || s.goalText != "question" {
				t.Fatalf("turn=%+v goalRounds=%d goalText=%q, want source %q", ts[0], s.goalRounds, s.goalText, want)
			}
		})
	}
}
