package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"

	"pideck/mobile/internal/app"
	"pideck/mobile/internal/model"
	"pideck/mobile/internal/transport"
)

// TestSendClearsDraftKeepsRequestIDAndRestoresOnFailure exercises the send
// path through a real HTTP service: the draft empties before the round trip,
// the pending bubble carries the request id, a failure restores the draft, and
// a retry reuses the same id instead of duplicating the turn.
func TestSendClearsDraftKeepsRequestIDAndRestoresOnFailure(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	attempt := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/chat" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		id, _ := body["messageId"].(string)
		mu.Lock()
		calls = append(calls, id)
		attempt++
		fail := attempt == 1
		mu.Unlock()
		if fail {
			time.Sleep(200 * time.Millisecond)
			http.Error(w, "rejected", http.StatusBadGateway)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer server.Close()
	tr := server.Client().Transport.(*http.Transport).Clone()
	tr.DisableKeepAlives = true
	tr.ForceAttemptHTTP2 = false
	previous := http.DefaultTransport
	http.DefaultTransport = tr
	defer func() { http.DefaultTransport = previous }()

	var a *mobileApp
	var draft *core.Signal[string]
	testApp := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		draft = core.NewSignal(cx, "")
		a = &mobileApp{
			cx:      cx,
			toasts:  ui.NewToaster(cx),
			busy:    core.NewSignal(cx, ""),
			health:  core.NewSignalFunc(cx, model.Health{}, nil),
			revoked: core.NewSignal(cx, false),
			pending: map[string]string{},
			retries: map[string]retryTurn{},
			chat:    core.NewSignalFunc(cx, chatData{}, nil),
			state:   core.NewSignalFunc(cx, app.State{}, nil),
			active:  core.NewSignal(cx, ""),
			ctx:     context.Background(),
			svc:     transport.New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"}),
		}
		return ui.Text("send", 14, ui.Regular, ui.ColorsOf(cx).Text)
	}, nsgotest.Size(390, 640))

	testApp.Post(func() { draft.Set("hello") })
	testApp.Settle()
	testApp.Post(func() { a.send("s1", "hello", draft) })
	testApp.Settle()
	if got := draft.Get(); got != "" {
		t.Fatalf("draft was not cleared before the round trip: %q", got)
	}
	if !hasPending(t, testApp, a, "hello") {
		t.Fatal("pending bubble missing while the turn is in flight")
	}

	waitFor(t, testApp, 3*time.Second, func() bool { return draft.Get() == "hello" })
	if hasPending(t, testApp, a, "hello") {
		t.Fatal("failed optimistic bubble was not removed")
	}

	testApp.Post(func() { a.send("s1", "hello", draft) })
	testApp.Settle()
	testApp.Settle()
	waitFor(t, testApp, 3*time.Second, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(calls) == 2
	})
	waitFor(t, testApp, 3*time.Second, func() bool { return draft.Get() == "" })
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 2 || calls[0] == "" || calls[0] != calls[1] {
		t.Fatalf("retry did not preserve the request id: %v", calls)
	}
	if got := draft.Get(); got != "" {
		t.Fatalf("draft not empty after accepted send: %q", got)
	}
}

func hasPending(t *testing.T, testApp *nsgotest.App, a *mobileApp, text string) bool {
	t.Helper()
	var found bool
	testApp.Post(func() {
		for _, m := range a.chat.Get().Messages {
			if m.Text == text && m.Pending {
				found = true
			}
		}
	})
	testApp.Settle()
	return found
}

func waitFor(t *testing.T, testApp *nsgotest.App, timeout time.Duration, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		testApp.Settle()
		if ok() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("condition not met within %s", timeout)
}
