//go:build !js && !android && !ios

package workbench

import (
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

func promptImportResultFixture(t *testing.T, response string, status int) (*app, func() func()) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(response))
	}))
	t.Cleanup(server.Close)
	st, err := newStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h, next := editorIOTestHost(t)
	return &app{
		cx: h.cx, st: st, toaster: ui.NewToaster(h.cx),
		promptImportURL:  core.NewSignal(h.cx, server.URL+"/pack.json"),
		promptImportBusy: core.NewSignal(h.cx, false),
		promptImportErr:  core.NewSignal(h.cx, ""),
		promptImportOpen: core.NewSignal(h.cx, true),
		prompts:          core.NewSignalFunc(h.cx, []promptItem(nil), nil),
	}, next
}

func TestPromptImportPublishesPreparedLibrary(t *testing.T) {
	a, next := promptImportResultFixture(t, `{"prompts":[{"title":"Prepared prompt","body":"Prepared body"}]}`, http.StatusOK)
	a.importPromptURL()
	publish := next()
	if !a.promptImportBusy.GetUntracked() || len(a.prompts.GetUntracked()) != 0 {
		t.Fatal("prompt import published before its worker result")
	}
	if err := os.RemoveAll(a.promptsDir()); err != nil {
		t.Fatal(err)
	}
	publish()
	list := a.prompts.GetUntracked()
	if len(list) != 1 || list[0].Title != "Prepared prompt" || list[0].Body != "Prepared body" {
		t.Fatalf("prompt import reread or lost its prepared library: %+v", list)
	}
	if a.promptImportBusy.GetUntracked() || a.promptImportOpen.GetUntracked() || a.promptImportErr.GetUntracked() != "" {
		t.Fatal("successful prompt import did not finish its dialog state")
	}
}

func TestPromptImportOutlivesSubmittingView(t *testing.T) {
	a, next := promptImportResultFixture(t, `{"prompts":[{"title":"Prepared prompt","body":"Prepared body"}]}`, http.StatusOK)
	a.lifetime = a.cx.Context()
	view := a.cx.Child()
	view.Post(a.importPromptURL)
	next()()
	publish := next()
	view.Dispose()
	publish()
	if a.promptImportBusy.GetUntracked() || a.promptImportOpen.GetUntracked() || len(a.prompts.GetUntracked()) != 1 {
		t.Fatal("disposing the submitting view discarded an application-owned import")
	}
}

func TestPromptImportDropsStalePublication(t *testing.T) {
	for _, change := range []string{"disposed", "other-store"} {
		t.Run(change, func(t *testing.T) {
			a, next := promptImportResultFixture(t, `{"prompts":[{"title":"Prepared prompt","body":"Prepared body"}]}`, http.StatusOK)
			a.importPromptURL()
			publish := next()
			if change == "disposed" {
				a.cx.Dispose()
			} else {
				a.st = &store{dir: t.TempDir()}
			}
			publish()
			if !a.promptImportBusy.GetUntracked() || !a.promptImportOpen.GetUntracked() || len(a.prompts.GetUntracked()) != 0 {
				t.Fatal("a stale prompt import changed the current graph")
			}
		})
	}
}

func TestPromptImportFailureKeepsDialogAndLibrary(t *testing.T) {
	a, next := promptImportResultFixture(t, "unavailable", http.StatusServiceUnavailable)
	a.prompts.Set([]promptItem{{Title: "Existing prompt", Body: "Existing body"}})
	a.importPromptURL()
	next()()
	if a.promptImportBusy.GetUntracked() || !a.promptImportOpen.GetUntracked() || a.promptImportErr.GetUntracked() != "HTTP 503" {
		t.Fatalf("failed import lost its retry state: busy=%v open=%v error=%q", a.promptImportBusy.GetUntracked(), a.promptImportOpen.GetUntracked(), a.promptImportErr.GetUntracked())
	}
	if list := a.prompts.GetUntracked(); len(list) != 1 || list[0].Title != "Existing prompt" {
		t.Fatalf("failed import replaced the published library: %+v", list)
	}
}
