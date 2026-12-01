package client

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

type mobileDraftRequest struct {
	Text     string             `json:"text"`
	Images   []remotewire.Image `json:"images"`
	Revision string             `json:"revision"`
}

func startMobileDraftProtection(t *testing.T, path string, status int, reply any, render func(*mobileApp) core.Node) (*nsgotest.App, *mobileApp, <-chan mobileDraftRequest, func()) {
	t.Helper()
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	requests, gate := make(chan mobileDraftRequest, 2), make(chan struct{})
	var once sync.Once
	release := func() { once.Do(func() { close(gate) }) }
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path != path || r.Method != http.MethodPost {
			_ = json.NewEncoder(w).Encode(remotewire.Transcript{ID: "s1"})
			return
		}
		var request mobileDraftRequest
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		requests <- request
		select {
		case <-gate:
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(reply)
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(server.Close)
	options := []nsgotest.Option{nsgotest.Size(420, 860)}
	if nsgotest.Target() == "" {
		options = append(options, nsgotest.ManualFrames())
	}
	var a *mobileApp
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.client = &remoteClient{base: server.URL, http: server.Client()}
		a.active.Set("s1")
		return render(a)
	}, options...)
	t.Cleanup(release)
	return screen, a, requests, release
}

func TestMobileFileSavePreservesNewerDraft(t *testing.T) {
	for _, tt := range []struct {
		name    string
		newline string
		edited  bool
		status  int
	}{
		{name: "unchanged", newline: "\n", status: http.StatusOK},
		{name: "edited", newline: "\n", edited: true, status: http.StatusOK},
		{name: "edited-crlf", newline: "\r\n", edited: true, status: http.StatusOK},
		{name: "failed", newline: "\n", edited: true, status: http.StatusConflict},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var reply any = remotewire.FileText{Revision: "r2"}
			if tt.status != http.StatusOK {
				reply = map[string]string{"error": "save failed"}
			}
			screen, a, requests, release := startMobileDraftProtection(t, "/api/file", tt.status, reply, func(a *mobileApp) core.Node {
				return core.Dynamic(func(*core.Scope) core.Node { return core.View{Children: a.fileEditorActions()} })
			})
			defer release()
			screen.Post(func() {
				a.fileText.Set("old" + tt.newline)
				a.fileEdit.project, a.fileEdit.path = "/tmp/project", "note.txt"
				a.fileEdit.text.Set("submitted\n")
				a.fileEdit.revision.Set("r1")
				a.fileEdit.writable.Set(true)
				a.fileEdit.open.Set(true)
			})
			screen.WaitFor("id:mobile-file-save", 5*time.Second)
			screen.Press("id:mobile-file-save")
			screen.WaitUntil(5*time.Second, func() bool { return len(requests) > 0 })
			if !screen.Find("id:mobile-file-save").Props.Busy {
				t.Fatal("save button did not report in-flight progress")
			}
			request := <-requests
			if request.Text != "submitted"+tt.newline || request.Revision != "r1" {
				t.Fatalf("save request = %+v, want submitted text with the original newline and revision", request)
			}
			if tt.edited {
				screen.Post(func() { a.fileEdit.text.Set("newer unsaved draft\n") })
				screen.Settle()
			}
			release()
			screen.WaitUntil(5*time.Second, func() bool { return !a.fileEdit.saving.GetUntracked() })
			if got := a.fileEdit.open.GetUntracked(); got != (tt.edited || tt.status != http.StatusOK) {
				t.Fatalf("editor open = %v, edited=%v status=%d", got, tt.edited, tt.status)
			}
			if a.fileEdit.open.GetUntracked() && screen.Find("id:mobile-file-save").Props.Busy {
				t.Fatal("save button remained busy after the request finished")
			}
			if tt.edited && a.fileEdit.text.GetUntracked() != "newer unsaved draft\n" {
				t.Fatal("save completion discarded the newer draft")
			}
			if tt.status == http.StatusOK {
				if a.fileText.GetUntracked() != "submitted"+tt.newline || a.fileEdit.revision.GetUntracked() != "r2" {
					t.Fatal("successful save did not advance the saved snapshot and revision")
				}
				if tt.edited {
					screen.Post(a.submitFileEdit)
					screen.WaitUntil(5*time.Second, func() bool { return len(requests) > 0 })
					next := <-requests
					if next.Text != "newer unsaved draft"+tt.newline || next.Revision != "r2" {
						t.Fatalf("follow-up save = %+v, want the newer draft based on r2", next)
					}
					screen.WaitUntil(5*time.Second, func() bool { return !a.fileEdit.saving.GetUntracked() })
					if a.fileEdit.open.GetUntracked() {
						t.Fatal("saving the unchanged latest draft did not finish editing")
					}
				}
			} else if a.fileText.GetUntracked() != "old"+tt.newline || a.fileEdit.revision.GetUntracked() != "r1" || a.fileEdit.err.GetUntracked() != "save failed" {
				t.Fatal("failed save changed the saved version or lost its error")
			}
		})
	}
}

func TestMobileRetryKeepsCurrentComposer(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusBadRequest} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			image := remotewire.Image{Name: "next.png", MimeType: "image/png", Data: []byte("next")}
			screen, a, requests, release := startMobileDraftProtection(t, "/api/sessions/s1/prompt", status,
				map[string]string{"error": "retry failed"}, func(a *mobileApp) core.Node {
					a.messages.Set([]remotewire.Message{{Role: "user", Text: "failed prompt"}, {Role: "error", Text: "request failed"}})
					a.draft.Set("current unsent draft")
					a.pending.Set([]remotewire.Image{image})
					return a.retryBar(a.cx)
				})
			defer release()
			screen.Press("id:mobile-retry")
			screen.WaitUntil(5*time.Second, func() bool { return len(requests) > 0 })
			request := <-requests
			if request.Text != "failed prompt" || len(request.Images) != 0 {
				t.Fatalf("retry request = %+v, want the failed prompt without current attachments", request)
			}
			if a.draft.GetUntracked() != "current unsent draft" || !reflect.DeepEqual(a.pending.GetUntracked(), []remotewire.Image{image}) {
				t.Fatal("retry changed the current composer")
			}
			if screen.Enabled("id:mobile-retry") {
				t.Fatal("retry stayed enabled while its request was in flight")
			}
			screen.Post(func() { a.draft.Set("edited while retrying") })
			screen.Settle()
			release()
			screen.WaitUntil(5*time.Second, func() bool { return !a.sending.GetUntracked() })
			if a.draft.GetUntracked() != "edited while retrying" || !reflect.DeepEqual(a.pending.GetUntracked(), []remotewire.Image{image}) {
				t.Fatal("retry completion replaced the newer composer")
			}
			if status != http.StatusOK && !strings.Contains(a.sendErr.GetUntracked(), "retry failed") {
				t.Fatalf("retry error = %q", a.sendErr.GetUntracked())
			}
		})
	}
}
