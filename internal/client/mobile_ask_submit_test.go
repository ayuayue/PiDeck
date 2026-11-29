package client

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileSimpleAskSubmitsCurrentText(t *testing.T) {
	for _, method := range []string{"input", "editor"} {
		t.Run(method, func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			requests := make(chan string, 2)
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if r.URL.Path != "/api/sessions/s1/answer" {
					_ = json.NewEncoder(w).Encode(remotewire.Transcript{ID: "s1"})
					return
				}
				var body struct {
					Value string `json:"value"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					http.Error(w, err.Error(), http.StatusBadRequest)
					return
				}
				requests <- body.Value
				if attempts.Add(1) == 1 {
					w.WriteHeader(http.StatusBadRequest)
					_ = json.NewEncoder(w).Encode(map[string]string{"error": "try again"})
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
			}))
			t.Cleanup(server.Close)
			var a *mobileApp
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newMobileApp(cx)
				a.client = &remoteClient{base: server.URL, http: server.Client()}
				a.active.Set("s1")
				a.ask.Set(&remotewire.Ask{Method: method, Title: "输入回答"})
				return core.Dynamic(func(cx *core.Scope) core.Node {
					if ask := a.ask.Get(); ask != nil {
						return a.simpleAskCard(cx, ask)
					}
					return core.View{}
				})
			}, nsgotest.Size(420, 860))

			screen.Type("id:mobile-ask-input", "先写的内容")
			screen.Clear("id:mobile-ask-input")
			screen.Type("id:mobile-ask-input", "点击时的回答 café")
			screen.Press("id:mobile-ask-send")
			screen.WaitUntil(5*time.Second, func() bool { return len(requests) > 0 })
			if got := <-requests; got != "点击时的回答 café" {
				t.Fatalf("submitted answer = %q, want the text present at click time", got)
			}
			screen.WaitUntil(5*time.Second, func() bool { return !a.askSending.GetUntracked() })
			if a.ask.GetUntracked() == nil || a.askText.GetUntracked() != "点击时的回答 café" {
				t.Fatal("failed submission discarded the question or its answer")
			}

			screen.Clear("id:mobile-ask-input")
			screen.Type("id:mobile-ask-input", "修改后的重试回答")
			screen.Press("id:mobile-ask-send")
			screen.WaitUntil(5*time.Second, func() bool { return len(requests) > 0 })
			if got := <-requests; got != "修改后的重试回答" {
				t.Fatalf("retried answer = %q, want the revised text", got)
			}
			screen.WaitUntil(5*time.Second, func() bool { return a.ask.GetUntracked() == nil })
			if got := a.askText.GetUntracked(); got != "" {
				t.Fatalf("successful answer kept stale text %q", got)
			}
		})
	}
}
