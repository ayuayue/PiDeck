//go:build !js && !android && !ios

package workbench

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestPromptCatalogBrowseFilterPreviewAndInstall(t *testing.T) {
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	st, err := newStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, lifetime: cx.Context(), st: st, toaster: ui.NewToaster(cx), chatWidthPctSig: core.NewSignal(cx, 80),
			promptStoreOpen: core.NewSignal(cx, true), promptStoreURL: core.NewSignal(cx, ""), promptStoreBusy: core.NewSignal(cx, false),
			promptStoreErr: core.NewSignal(cx, ""), promptStoreInstalling: core.NewSignal(cx, ""), promptStoreList: core.NewSignalFunc(cx, []promptIndexEntry(nil), nil),
			prompts: core.NewSignalFunc(cx, []promptItem(nil), nil), resources: core.NewSignalFunc(cx, resourceReport{}, nil)}
		a.loadPromptCatalog("official")
		return a.promptStoreDialog()
	}, nsgotest.Size(1000, 800))
	screen.WaitFor("id:prompt-catalog-entry-review", 5*time.Second)
	screen.Type("id:prompt-store-query", "no matching prompt")
	screen.WaitForGone("id:prompt-catalog-entry-review", 5*time.Second)
	screen.Clear("id:prompt-store-query")
	screen.Press("id:prompt-catalog-entry-review-select")
	screen.WaitFor("id:prompt-catalog-copy-review", 5*time.Second)
	screen.Press("id:prompt-catalog-copy-review")
	if !strings.Contains(screen.Clipboard, "Review the staged changes") {
		t.Fatalf("preview copied %q", screen.Clipboard)
	}
	screen.Press("id:prompt-catalog-add-review")
	screen.WaitForGone("id:prompt-catalog-add-review", 5*time.Second)
	screen.Press("id:prompt-catalog-pi-review")
	screen.WaitForGone("id:prompt-catalog-pi-review", 5*time.Second)
	if list := a.loadPrompts(); len(list) == 0 {
		t.Fatal("catalog prompt was not saved")
	}
	if list := readPiPromptTemplates(); len(list) != 1 || list[0].Name != "review" {
		t.Fatalf("pi templates after install = %+v", list)
	}
	screen.Post(func() { a.resourceBrowser().prompts.category.Set("missing category"); a.loadPromptCatalog("official") })
	screen.WaitFor("id:prompt-catalog-entry-review", 5*time.Second)
	if a.resourceBrowser().prompts.category.GetUntracked() != "" {
		t.Fatal("changing source retained the previous category")
	}
}

func TestSkillCatalogIgnoresLateResponseAndShowsRetry(t *testing.T) {
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	requested := make(chan struct{}, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			requested <- struct{}{}
			<-r.Context().Done()
			return
		}
		if r.URL.Path == "/fail" {
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(`{"skills":[{"id":"fast","name":"Fast result","url":"https://example.com/SKILL.md"}]}`))
	}))
	defer srv.Close()
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, lifetime: cx.Context(), chatWidthPctSig: core.NewSignal(cx, 80),
			skillStoreOpen: core.NewSignal(cx, true), skillStoreURL: core.NewSignal(cx, srv.URL+"/slow"), skillStoreBusy: core.NewSignal(cx, false),
			skillStoreErr: core.NewSignal(cx, ""), skillStoreInstalling: core.NewSignal(cx, ""), skillStoreList: core.NewSignalFunc(cx, []skillIndexEntry(nil), nil)}
		a.resourceBrowser().skills.source.Set("custom")
		a.loadSkillIndex()
		return a.skillStoreDialog()
	}, nsgotest.Size(1000, 800))
	screen.WaitUntil(5*time.Second, func() bool {
		select {
		case <-requested:
			return true
		default:
			return false
		}
	})
	screen.Post(func() { a.skillStoreURL.Set(srv.URL + "/fast"); a.loadSkillIndex() })
	screen.WaitFor("id:skill-store-entry-fast", 5*time.Second)
	screen.Type("id:skill-store-query", "Fast")
	screen.Submit("id:skill-store-query")
	if a.resourceBrowser().skills.source.GetUntracked() != "custom" {
		t.Fatal("filtering a custom catalog changed its source")
	}
	screen.Post(func() { a.skillStoreURL.Set(srv.URL + "/fail"); a.loadSkillIndex() })
	screen.WaitFor("id:catalog-error", 5*time.Second)
	if a.skillStoreBusy.GetUntracked() {
		t.Fatal("failed request retained the loading state")
	}
	screen.Press("id:skill-store-close")
	if a.skillStoreOpen.GetUntracked() {
		t.Fatal("close did not dismiss the market")
	}
}

func TestCatalogIndexesHonorCanceledContext(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("canceled request reached the server") }))
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := fetchSkillIndexContext(ctx, srv.URL); err == nil {
		t.Fatal("skill index ignored cancellation")
	}
	if _, err := fetchPromptIndexContext(ctx, srv.URL); err == nil {
		t.Fatal("prompt index ignored cancellation")
	}
}
