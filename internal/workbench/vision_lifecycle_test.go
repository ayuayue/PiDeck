//go:build !js && !android && !ios

package workbench

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

// Each request waits for its own response so obsolete callbacks can be applied
// after edits or a newer dialog request, without timing assumptions.
func visionLifecycleFixture(t *testing.T, statuses ...int) (*app, <-chan func(), string) {
	t.Helper()
	replies := make(chan int, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case status := <-replies:
			if status != http.StatusOK {
				http.Error(w, "fixture failure", status)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"choices": []map[string]any{{"message": map[string]any{"content": "fixture description"}}}})
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(srv.Close)
	previousClient, previousLongClient := appHTTPClient, appHTTPLongClient
	client := srv.Client()
	client.Timeout = 5 * time.Second
	appHTTPClient, appHTTPLongClient = client, client
	t.Cleanup(func() { appHTTPClient, appHTTPLongClient = previousClient, previousLongClient })
	cfgDir := t.TempDir()
	models := `{"providers":{"acme":{"baseUrl":` + strconvQuote(srv.URL) + `,"apiKey":"fixture"},"other":{"baseUrl":` + strconvQuote(srv.URL) + `,"apiKey":"fixture"}}}`
	if err := os.WriteFile(filepath.Join(cfgDir, "models.json"), []byte(models), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PIDECK_V2_PI_CONFIG", cfgDir)
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	photo := filepath.Join(t.TempDir(), "photo.png")
	raw, err := base64.StdEncoding.DecodeString(tinyPNG)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(photo, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	posts := make(chan func(), 16)
	cx := core.NewRoot(core.RootOptions{CheckCommits: true, Post: func(fn func()) { posts <- fn }})
	t.Cleanup(cx.Dispose)
	a := newVisionLifecycleApp(cx)
	a.openVisionDialog()
	a.visionPath.Set(photo)
	// Queue responses before starting workers; completion is observed through Post.
	if len(statuses) == 0 {
		statuses = []int{200, 200, 200, 200, 200, 200}
	}
	for _, status := range statuses {
		replies <- status
	}
	return a, posts, photo
}

func newVisionLifecycleApp(cx *core.Scope) *app {
	return &app{cx: cx, toaster: ui.NewToaster(cx), cfg: config{VisionProvider: "acme", VisionModel: "vision-1"},
		activeID: core.NewSignal(cx, "session"), byID: map[string]*session{"session": {draft: core.NewSignal(cx, "draft")}},
		visionOpen: core.NewSignal(cx, false), visionPath: core.NewSignal(cx, ""),
		visionQuestion: core.NewSignal(cx, ""), visionModel: core.NewSignal(cx, ""),
		visionProvider: core.NewSignal(cx, ""), visionBusy: core.NewSignal(cx, false),
		visionErr: core.NewSignal(cx, ""), visionText: core.NewSignal(cx, ""),
	}
}

func visionLifecyclePost(t *testing.T, posts <-chan func()) func() {
	t.Helper()
	select {
	case fn := <-posts:
		return fn
	case <-time.After(5 * time.Second):
		t.Fatal("vision callback was not posted")
		return nil
	}
}

func TestVisionResultInputChanges(t *testing.T) {
	for _, field := range []string{"path", "question", "model", "provider"} {
		t.Run(field, func(t *testing.T) {
			a, posts, photo := visionLifecycleFixture(t)
			a.runVision()
			visionLifecyclePost(t, posts)()
			if a.visionText.GetUntracked() != "fixture description" {
				t.Fatalf("fixture did not succeed: text=%q error=%q busy=%v", a.visionText.GetUntracked(), a.visionErr.GetUntracked(), a.visionBusy.GetUntracked())
			}
			switch field {
			case "path":
				other := filepath.Join(t.TempDir(), "other.png")
				raw, err := os.ReadFile(photo)
				if err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(other, raw, 0o600); err != nil {
					t.Fatal(err)
				}
				a.visionPath.Set(other) // Also the native picker's direct signal-write path.
			case "question":
				a.visionQuestion.Set("new question")
			case "model":
				a.visionModel.Set("vision-2")
			case "provider":
				a.visionProvider.Set("other")
			}
			a.insertVisionText()
			if got := a.active().draft.GetUntracked(); got != "draft" {
				t.Fatalf("stale result inserted: %q", got)
			}
			if !a.visionOpen.GetUntracked() {
				t.Fatal("stale insert closed the dialog")
			}
			a.runVision()
			visionLifecyclePost(t, posts)()
			if a.visionBusy.GetUntracked() || a.visionErr.GetUntracked() != "" {
				t.Fatal("edited inputs could not be described again")
			}
		})
	}
}

func TestVisionIgnoresObsoleteCallbacks(t *testing.T) {
	for _, mode := range []string{"path", "question", "model", "provider", "close", "reopen", "reopen-error"} {
		t.Run(mode, func(t *testing.T) {
			status := http.StatusOK
			if mode == "reopen-error" {
				status = http.StatusInternalServerError
			}
			a, posts, photo := visionLifecycleFixture(t, status, http.StatusOK)
			a.runVision()
			old := visionLifecyclePost(t, posts)
			switch mode {
			case "path":
				a.visionPath.Set(photo + ".new")
			case "question":
				a.visionQuestion.Set("new question")
			case "model":
				a.visionModel.Set("vision-2")
			case "provider":
				a.visionProvider.Set("other")
			case "close":
				a.visionOpen.Set(false)
			case "reopen", "reopen-error":
				a.visionOpen.Set(false)
				a.openVisionDialog()
				a.visionPath.Set(photo)
				a.runVision()
			}
			old()
			if a.visionText.GetUntracked() != "" || a.visionErr.GetUntracked() != "" {
				t.Fatal("obsolete callback published a result")
			}
			if mode == "reopen" || mode == "reopen-error" {
				if !a.visionBusy.GetUntracked() {
					t.Fatal("old callback cleared the new request's busy state")
				}
				visionLifecyclePost(t, posts)()
				if a.visionText.GetUntracked() != "fixture description" {
					t.Fatal("current callback did not publish")
				}
			} else if mode != "close" && a.visionBusy.GetUntracked() {
				t.Fatal("discarded request left busy set")
			}
		})
	}
}

func TestVisionFailureRetry(t *testing.T) {
	a, posts, _ := visionLifecycleFixture(t, http.StatusInternalServerError, http.StatusOK)
	a.runVision()
	visionLifecyclePost(t, posts)()
	if a.visionErr.GetUntracked() == "" || a.visionBusy.GetUntracked() {
		t.Fatal("failure did not allow retry")
	}
	a.runVision()
	visionLifecyclePost(t, posts)()
	if a.visionErr.GetUntracked() != "" || a.visionText.GetUntracked() != "fixture description" {
		t.Fatalf("retry did not succeed: text=%q error=%q busy=%v", a.visionText.GetUntracked(), a.visionErr.GetUntracked(), a.visionBusy.GetUntracked())
	}
}

func TestVisionDialogKeepsRunAndHidesStaleResult(t *testing.T) {
	// Reuse the isolated disk/HTTP fixture, but build the dialog on its own UI graph.
	_, _, photo := visionLifecycleFixture(t)
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = newVisionLifecycleApp(cx)
		a.openVisionDialog()
		a.visionPath.Set(photo)
		return a.visionDialog()
	}, nsgotest.Size(1000, 850))
	screen.Post(a.runVision)
	screen.WaitFor("id:vision-result", 5*time.Second)
	if !screen.Exists("id:vision-run") || !screen.Enabled("id:vision-run") {
		t.Fatal("success removed the run action")
	}
	shot(screen, "ui-audit/vision-rerun")
	for _, input := range []struct {
		id    string
		value *core.Signal[string]
	}{{"vision-path", a.visionPath}, {"vision-question", a.visionQuestion}, {"vision-model", a.visionModel}} {
		before := screen.Find("id:" + input.id).ID
		original := input.value.GetUntracked()
		const addition = "中文追加abcdef"
		screen.Type("id:"+input.id, addition)
		// Native focus places the caret at the clicked location; preserve the
		// original text and every inserted character without assuming its offset.
		if got := input.value.GetUntracked(); strings.Count(got, addition) != 1 || strings.Replace(got, addition, "", 1) != original {
			t.Fatalf("%s lost input after invalidating a visible result: %q", input.id, got)
		}
		if after := screen.Find("id:" + input.id).ID; after != before {
			t.Fatalf("%s changed input identity from %d to %d when its result became stale", input.id, before, after)
		}
		screen.Post(func() { input.value.Set(original) })
		screen.Settle()
	}
	for _, field := range []string{"path", "question", "model", "provider"} {
		screen.Post(func() {
			switch field {
			case "path":
				a.visionPath.Set(photo + ".new")
			case "question":
				a.visionQuestion.Set("new question")
			case "model":
				a.visionModel.Set("vision-2")
			case "provider":
				a.visionProvider.Set("other")
			}
		})
		screen.Settle()
		if screen.Exists("id:vision-result") || screen.Exists("id:vision-copy") || screen.Exists("id:vision-insert") {
			t.Fatalf("%s edit left stale result actions visible", field)
		}
		screen.Post(func() {
			a.visionPath.Set(photo)
			a.visionQuestion.Set(defaultVisionQuestion)
			a.visionModel.Set("vision-1")
			a.visionProvider.Set("acme")
		})
		screen.Settle()
	}
}
