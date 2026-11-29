package client

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
)

func newVisitCallbackMobileApp(t *testing.T) (*mobileApp, <-chan func()) {
	t.Helper()
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	posts := make(chan func(), 16)
	cx := core.NewRoot(core.RootOptions{CheckCommits: true, Post: func(fn func()) { posts <- fn }})
	t.Cleanup(cx.Dispose)
	return newMobileApp(cx), posts
}

func startVisitCallbackServer(t *testing.T, a *mobileApp, gatePath string, status int, reply any) (<-chan string, <-chan struct{}, func()) {
	t.Helper()
	requests := make(chan string, 16)
	started := make(chan struct{}, 1)
	replied := make(chan struct{}, 1)
	releaseCh := make(chan struct{})
	var once sync.Once
	release := func() { once.Do(func() { close(releaseCh) }) }
	askB := &remotewire.Ask{Method: "choice", Title: "Approval", Questions: []remotewire.AskQuestion{
		{ID: "question", Type: "input", Question: "Choose?"},
	}}
	snapshot := remotewire.Snapshot{Projects: []remotewire.Project{{Path: "/tmp/project", Sessions: []remotewire.Session{
		{ID: "s1", Title: "Source", Mode: modePlan},
		{ID: "s2", Title: "Current", Mode: modeImage},
	}}}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests <- r.Method + " " + r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == gatePath {
			started <- struct{}{}
			select {
			case <-releaseCh:
			case <-r.Context().Done():
				return
			}
			w.WriteHeader(status)
			if status >= 400 {
				_ = json.NewEncoder(w).Encode(map[string]string{"error": "old request failed"})
			} else {
				_ = json.NewEncoder(w).Encode(reply)
			}
			replied <- struct{}{}
			return
		}
		switch {
		case r.URL.Path == "/api/state":
			_ = json.NewEncoder(w).Encode(snapshot)
		case r.URL.Path == "/api/session/s2":
			_ = json.NewEncoder(w).Encode(remotewire.Transcript{ID: "s2", Title: "Current", Ask: askB})
		case strings.HasSuffix(r.URL.Path, "/options"):
			_ = json.NewEncoder(w).Encode(remotewire.Options{Mode: modeImage})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{})
		}
	}))
	t.Cleanup(srv.Close)
	t.Cleanup(release)
	a.client = &remoteClient{base: srv.URL, source: srv.URL, http: srv.Client()}
	t.Cleanup(func() { a.client.close() })
	return requests, started, func() {
		release()
		select {
		case <-replied:
		case <-time.After(5 * time.Second):
		}
	}
}

func waitVisitCallbackRequests(t *testing.T, requests <-chan string, wants ...string) {
	t.Helper()
	remaining := make(map[string]bool, len(wants))
	for _, want := range wants {
		remaining[want] = true
	}
	deadline := time.After(5 * time.Second)
	var seen []string
	for len(remaining) > 0 {
		select {
		case got := <-requests:
			seen = append(seen, got)
			delete(remaining, got)
		case <-deadline:
			t.Fatalf("requests %v did not reach the server; observed %v", wants, seen)
		}
	}
}

func runVisitCallbackPosts(t *testing.T, posts <-chan func(), count int) {
	t.Helper()
	for range count {
		select {
		case fn := <-posts:
			fn()
		case <-time.After(5 * time.Second):
			t.Fatal("network result was not posted")
		}
	}
}

func TestMobileAnswerIgnoresPreviousSession(t *testing.T) {
	a, posts := newVisitCallbackMobileApp(t)
	requests, started, finish := startVisitCallbackServer(t, a, "/api/sessions/s1/answer", http.StatusOK, map[string]bool{"ok": true})
	askA := &remotewire.Ask{Method: "choice", Title: "Approval", Questions: []remotewire.AskQuestion{
		{ID: "question", Type: "input", Question: "Choose?"},
	}}
	a.active.Set("s1")
	a.sessionSeq = 1
	a.ask.Set(askA)
	a.resetAskDraft(askA)
	a.askText.Set("typed for A")
	a.setAskText("question", "typed for A")
	a.setAskAnswer(remotewire.AskAnswer{ID: "question", Type: "input", Value: "typed for A"})
	a.answer(map[string]any{"text": "typed for A"})
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("answer request did not reach the server")
	}

	a.openSession("s2", "Current")
	waitVisitCallbackRequests(t, requests, "GET /api/session/s2", "GET /api/session/s2/options")
	runVisitCallbackPosts(t, posts, 2)
	askB := a.ask.GetUntracked()
	if askB == nil || askB.Title != "Approval" {
		t.Fatalf("current session question = %+v, want Approval", askB)
	}
	if a.askSending.GetUntracked() {
		t.Error("leaving the previous session kept its answer marked as sending")
	}
	if a.askText.GetUntracked() != "" || len(a.askPicks.GetUntracked()) != 0 || len(a.askTexts.GetUntracked()) != 0 {
		t.Errorf("same-shaped question inherited previous answers: text=%q picks=%+v fields=%v", a.askText.GetUntracked(), a.askPicks.GetUntracked(), a.askTexts.GetUntracked())
	}
	a.askText.Set("typed for B")
	a.setAskText("question", "typed for B")
	a.setAskAnswer(remotewire.AskAnswer{ID: "question", Type: "input", Value: "typed for B"})
	finish()
	runVisitCallbackPosts(t, posts, 1)

	if got := a.ask.GetUntracked(); !sameAsk(got, askB) {
		t.Errorf("previous answer replaced current question: got %+v, want %+v", got, askB)
	}
	if got := a.askText.GetUntracked(); got != "typed for B" {
		t.Errorf("previous answer cleared current text: got %q", got)
	}
	if got := a.askTexts.GetUntracked()["question"]; got != "typed for B" {
		t.Errorf("previous answer cleared current field: got %q", got)
	}
	if got, ok := a.askAnswer("question"); !ok || got.Value != "typed for B" {
		t.Errorf("previous answer cleared current selection: answer=%+v present=%v", got, ok)
	}
	if a.askSending.GetUntracked() {
		t.Error("previous answer left the current session marked as sending")
	}
}

func TestMobileModeIgnoresPreviousSession(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
	}{
		{name: "success", status: http.StatusOK},
		{name: "failure", status: http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, posts := newVisitCallbackMobileApp(t)
			requests, started, finish := startVisitCallbackServer(t, a, "/api/sessions/s1/mode", tc.status, map[string]string{"mode": modeGoal})
			a.active.Set("s1")
			a.sessionSeq = 1
			a.mode.Set(modePlan)
			a.chooseMode(modeGoal)
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("mode request did not reach the server")
			}

			a.openSession("s2", "Current")
			waitVisitCallbackRequests(t, requests, "GET /api/session/s2", "GET /api/session/s2/options")
			runVisitCallbackPosts(t, posts, 2)
			a.sendErr.Set("current session notice")
			a.notice.Set("current notice")
			finish()
			runVisitCallbackPosts(t, posts, 1)

			if got := a.mode.GetUntracked(); got != modeImage {
				t.Errorf("previous mode response changed current mode: got %q, want %q", got, modeImage)
			}
			if got := a.sendErr.GetUntracked(); got != "current session notice" {
				t.Errorf("previous mode response changed current error: got %q", got)
			}
			if got := a.notice.GetUntracked(); got != "current notice" {
				t.Errorf("previous mode response replaced current notice: got %q", got)
			}
		})
	}
}

func TestMobileAskSendingResetsWhenSessionLeaves(t *testing.T) {
	for _, action := range []string{"open", "close", "disconnect"} {
		t.Run(action, func(t *testing.T) {
			a, _ := newVisitCallbackMobileApp(t)
			a.active.Set("s1")
			ask := &remotewire.Ask{Method: "choice", Title: "Current", Questions: []remotewire.AskQuestion{{ID: "q", Type: "input", Question: "Current?"}}}
			a.ask.Set(ask)
			a.resetAskDraft(ask)
			a.askText.Set("old text")
			a.setAskText("q", "old text")
			a.setAskAnswer(remotewire.AskAnswer{ID: "q", Type: "input", Value: "old text"})
			a.askSending.Set(true)
			switch action {
			case "open":
				a.openSession("s2", "Current")
			case "close":
				a.closeSession()
			case "disconnect":
				a.disconnectWith("offline")
			}
			if a.askSending.GetUntracked() {
				t.Fatalf("%s session kept an old answer in flight", action)
			}
			if a.askText.GetUntracked() != "" || len(a.askPicks.GetUntracked()) != 0 || len(a.askTexts.GetUntracked()) != 0 {
				t.Fatalf("%s session kept the previous question draft: text=%q picks=%+v fields=%v", action, a.askText.GetUntracked(), a.askPicks.GetUntracked(), a.askTexts.GetUntracked())
			}
		})
	}
}
