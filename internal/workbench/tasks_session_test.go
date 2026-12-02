//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestTaskSessionValidatesBeforeRegistering(t *testing.T) {
	for _, tc := range []struct {
		name    string
		backend string
		preset  string
		trusted bool
		wantErr bool
	}{
		{name: "deleted preset", backend: "acp", preset: "deleted-preset", trusted: true, wantErr: true},
		{name: "untrusted project", backend: "pi", wantErr: true},
		{name: "pi", backend: "pi", trusted: true},
		{name: "acp", backend: "acp", preset: "claude", trusted: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			project := t.TempDir()
			var a *app
			var ws *workspace
			var created *session
			var err error
			nsgotest.Start(t, func(cx *core.Scope) core.Node {
				ws = &workspace{Path: project, Target: localTarget,
					Sessions: core.NewSignalFunc(cx, []*session(nil), nil)}
				a = &app{cx: cx, byID: map[string]*session{},
					workspaces: core.NewSignalFunc(cx, []*workspace{ws}, nil)}
				if tc.trusted {
					a.cfg.TrustedProjects = []string{trustKey(ws)}
				}
				created, err = a.taskSession(scheduledTask{Name: "Daily", Project: project,
					Backend: tc.backend, ACPPreset: tc.preset}, acpPresetIn(acpPresets(), tc.preset), nil)
				return core.View{}
			})
			if (err != nil) != tc.wantErr {
				t.Fatalf("taskSession error = %v, want error %v", err, tc.wantErr)
			}
			want := 1
			if tc.wantErr {
				want = 0
				if created != nil {
					t.Errorf("rejected task returned a session: %s", created.ID)
				}
			} else if created == nil || created.backend != tc.backend || created.acpPreset != tc.preset {
				t.Fatalf("created session = %+v, want backend %q, preset %q", created, tc.backend, tc.preset)
			}
			if len(a.byID) != want || len(a.all) != want || len(ws.Sessions.GetUntracked()) != want {
				t.Fatalf("registered sessions = byID:%d all:%d project:%d, want %d",
					len(a.byID), len(a.all), len(ws.Sessions.GetUntracked()), want)
			}
		})
	}
}

func TestTaskRunKeepsParentOutcomeAfterChildFailure(t *testing.T) {
	screen, a, s := taskRunFixture(t, func(a *app, s *session) {
		a.finishTurn(s, s.turns.GetUntracked()[0].ID, chat.Completed, "")
		a.applyEvent(s, piEvent{Type: "message_end", Message: json.RawMessage(`{"role":"custom","content":"<task-notification><task-id>child-run</task-id><status>failed</status><result>child failed</result></task-notification>"}`)})
		ts := s.turns.GetUntracked()
		if len(ts) != 2 || !ts[1].System || ts[1].Status != chat.Failed {
			t.Errorf("want completed prompt followed by a failed notice, got %+v", ts)
		}
	})
	run := waitForTaskRun(t, screen, a, s, taskOK)
	if run.Error != "" {
		t.Errorf("successful run has an error: %q", run.Error)
	}
}

func TestTaskRunWaitsForPiRetry(t *testing.T) {
	screen, a, s := taskRunFixture(t, nil)
	onNativeUI(t, screen, a, func() {
		a.applyEvent(s, piEvent{Type: "message_end", Message: json.RawMessage(`{"role":"assistant","stopReason":"error","errorMessage":"temporary failure"}`)})
		if tt := s.turns.GetUntracked()[0]; tt.Status != chat.Failed || !tt.End.IsZero() {
			t.Errorf("want a provisional failed turn, got %+v", tt)
		}
	})
	taskWrites.Wait()
	screen.Settle()
	if got := a.taskRunList()[0].Status; got != taskRunning {
		t.Fatalf("task run = %q after provisional error, want %q", got, taskRunning)
	}
	onNativeUI(t, screen, a, func() {
		a.applyEvent(s, piEvent{Type: "auto_retry_start", Attempt: 1, MaxAttempts: 2, DelayMs: 1000})
		a.finishTurn(s, s.turns.GetUntracked()[0].ID, chat.Completed, "")
	})
	waitForTaskRun(t, screen, a, s, taskOK)
}

func TestTaskRunTimeoutStopsSubmittedTurn(t *testing.T) {
	screen, a, s := taskRunFixture(t, nil)
	screen.Advance(time.Minute)
	waitForTaskRun(t, screen, a, s, taskTimeout)
	onNativeUI(t, screen, a, func() {
		if tt := s.turns.GetUntracked()[0]; tt.Status != chat.Cancelled {
			t.Errorf("timed-out turn = %q, want %q", tt.Status, chat.Cancelled)
		}
	})
}

func taskRunFixture(t *testing.T, onTurnStart func(*app, *session)) (*nsgotest.App, *app, *session) {
	t.Helper()
	screen, a := taskWriteFixture(t)
	task := *a.taskByID("first")
	task.Project = t.TempDir()
	task.TimeoutMin = 1
	var s *session
	onNativeUI(t, screen, a, func() {
		ws := &workspace{Path: task.Project, Name: "Project", Target: localTarget,
			Sessions: core.NewSignalFunc(a.cx, []*session(nil), nil)}
		a.workspaces.Set([]*workspace{ws})
		a.cfg.TrustedProjects = []string{trustKey(ws)}
		a.st.c = &config{}
		a.st.path = filepath.Join(a.st.dir, "config.json")
		a.byID = map[string]*session{}
		a.askSeq = core.NewSignal(a.cx, 0)
		a.on(eventSessionCreated, func(ev appEvent) {
			s = ev.Session
			// Keep startup pending so no subprocess is needed to drive the turn.
			s.starting = true
		})
		if onTurnStart != nil {
			a.on(eventTurnStart, func(ev appEvent) { onTurnStart(a, ev.Session) })
		}
	})
	a.runTask(task, "r1")
	screen.Settle()
	if s == nil || len(s.turns.GetUntracked()) == 0 {
		t.Fatal("task did not create a session and submit a turn")
	}
	return screen, a, s
}

func waitForTaskRun(t *testing.T, screen *nsgotest.App, a *app, s *session, want string) taskRun {
	t.Helper()
	screen.WaitUntil(5*time.Second, func() bool { return a.taskRunList()[0].Status != taskRunning })
	file := readTaskFile(t, a)
	run := file.Runs[0]
	if run.Status != want || run.SessionID != s.ID || file.Tasks[0].LastStatus != want {
		t.Fatalf("recorded run = %+v, task status = %q, want %q for session %q", run, file.Tasks[0].LastStatus, want, s.ID)
	}
	return run
}
