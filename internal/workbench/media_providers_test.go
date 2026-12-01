//go:build !js && !android && !ios

package workbench

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

// The UI thread only starts a vision request; a missing picture or provider
// is found by the worker and reported through Post.
func TestVisionWorkerReportsFileErrors(t *testing.T) {
	for _, tc := range []struct {
		name, want string
		setup      func(t *testing.T, a *app)
	}{
		{"missing-picture", "读不了这张图片：", func(t *testing.T, a *app) {
			a.visionPath.Set(filepath.Join(t.TempDir(), "gone.png"))
		}},
		{"missing-provider", errNoMediaProvider.Error(), func(t *testing.T, a *app) {
			if err := os.Remove(filepath.Join(os.Getenv("PIDECK_V2_PI_CONFIG"), "models.json")); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, posts, _ := visionLifecycleFixture(t)
			tc.setup(t, a)
			a.runVision()
			if !a.visionBusy.GetUntracked() || a.visionErr.GetUntracked() != "" {
				t.Fatalf("runVision finished on the UI thread: busy=%t error=%q", a.visionBusy.GetUntracked(), a.visionErr.GetUntracked())
			}
			visionLifecyclePost(t, posts)()
			if got := a.visionErr.GetUntracked(); !strings.HasPrefix(got, tc.want) || a.visionBusy.GetUntracked() {
				t.Fatalf("worker result: error=%q busy=%t, want prefix %q and idle", got, a.visionBusy.GetUntracked(), tc.want)
			}
		})
	}
}

func TestVisionUnknownProviderUsesFirstListed(t *testing.T) {
	a, posts, _ := visionLifecycleFixture(t)
	a.cfg.VisionProvider = "removed"
	a.visionProvider.Set("removed")
	a.runVision()
	visionLifecyclePost(t, posts)()
	if got := a.visionText.GetUntracked(); got != "fixture description" || a.cfg.VisionProvider != "acme" {
		t.Fatalf("unknown provider: text=%q saved provider=%q error=%q, want the first provider acme",
			got, a.cfg.VisionProvider, a.visionErr.GetUntracked())
	}
}

func imageRequestFixture(t *testing.T) (*app, <-chan func()) {
	t.Helper()
	a, _, posts := newFileDropFixture(t)
	cx := a.cx
	a.imageOpen = core.NewSignal(cx, true)
	a.imageProvider = core.NewSignal(cx, "")
	a.imageModel = core.NewSignal(cx, "local-fixture")
	a.imagePrompt = core.NewSignal(cx, "fixture")
	a.imageSize = core.NewSignal(cx, "1024x1024")
	a.imageCount = core.NewSignal(cx, 1)
	a.imageRef = core.NewSignal(cx, "")
	a.imageBusy = core.NewSignal(cx, false)
	a.imageErr = core.NewSignal(cx, "")
	a.imageResults = core.NewSignalFunc(cx, []generatedImage(nil), nil)
	a.imageSelected = core.NewSignal(cx, 0)
	cfgDir := t.TempDir()
	models := `{"providers":{"first":{"baseUrl":"http://127.0.0.1:1","apiKey":"fixture"}}}`
	if err := os.WriteFile(filepath.Join(cfgDir, "models.json"), []byte(models), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PIDECK_V2_PI_CONFIG", cfgDir)
	return a, posts
}

func TestImageWorkerReadsReference(t *testing.T) {
	a, posts := imageRequestFixture(t)
	a.imageRef.Set(filepath.Join(t.TempDir(), "gone.png"))
	a.generateImageNow()
	if !a.imageBusy.GetUntracked() || a.imageErr.GetUntracked() != "" {
		t.Fatalf("generateImageNow read the reference on the UI thread: busy=%t error=%q", a.imageBusy.GetUntracked(), a.imageErr.GetUntracked())
	}
	applyFileDrop(t, posts)
	if got := a.imageErr.GetUntracked(); !strings.HasPrefix(got, "读不了参考图：") || a.imageBusy.GetUntracked() {
		t.Fatalf("worker result: error=%q busy=%t, want a reference read error and idle", got, a.imageBusy.GetUntracked())
	}
}

func TestImageUnknownProviderIsRefused(t *testing.T) {
	a, posts := imageRequestFixture(t)
	a.imageProvider.Set("removed")
	a.generateImageNow()
	applyFileDrop(t, posts)
	if got := a.imageErr.GetUntracked(); got != errNoMediaProvider.Error() {
		t.Fatalf("unknown image provider error = %q, want %q", got, errNoMediaProvider.Error())
	}
}

func TestProviderFor(t *testing.T) {
	list := []providerConfig{{ID: "a"}, {ID: "b"}}
	for _, tc := range []struct {
		id         string
		anyUnknown bool
		want       string
	}{
		{"b", false, "b"}, {"", false, "a"}, {"gone", false, ""}, {"gone", true, "a"},
	} {
		got := ""
		if cfg := providerFor(list, tc.id, tc.anyUnknown); cfg != nil {
			got = cfg.ID
		}
		if got != tc.want {
			t.Errorf("providerFor(%q, %t) = %q, want %q", tc.id, tc.anyUnknown, got, tc.want)
		}
	}
	if cfg := providerFor(nil, "", true); cfg != nil {
		t.Fatalf("empty list picked %+v", cfg)
	}
}

// Reopening rereads models.json; the arriving list must not rebuild the
// dialog's inputs.
func TestVisionDialogProvidersRefreshKeepsInput(t *testing.T) {
	_, _, photo := visionLifecycleFixture(t, http.StatusOK)
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = newVisionLifecycleApp(cx)
		a.openVisionDialog()
		a.visionPath.Set(photo)
		return a.visionDialog()
	}, nsgotest.Size(1000, 850))
	screen.WaitFor(`text:"acme"`, 5*time.Second)
	if !screen.Enabled("id:vision-run") {
		t.Fatal("run action stayed disabled after providers were read")
	}
	screen.Type("id:vision-question", "keep ")
	before := screen.Find("id:vision-question").ID
	cfgDir := os.Getenv("PIDECK_V2_PI_CONFIG")
	models := `{"providers":{"acme":{"baseUrl":"http://127.0.0.1:1"},"third":{"baseUrl":"http://127.0.0.1:1"}}}`
	if err := os.WriteFile(filepath.Join(cfgDir, "models.json"), []byte(models), 0o600); err != nil {
		t.Fatal(err)
	}
	screen.Post(func() { a.visionOpen.Set(false) })
	screen.Settle()
	screen.Post(func() { a.visionOpen.Set(true) })
	screen.WaitFor(`text:"third"`, 5*time.Second)
	screen.Type("id:vision-question", "typing")
	field := screen.Find("id:vision-question")
	if field.ID != before || !strings.HasSuffix(field.Text, "keep typing") {
		t.Fatalf("provider refresh disturbed the question: id=%v want=%v text=%q", field.ID, before, field.Text)
	}
	if nsgotest.Target() != "" {
		screen.Screenshot("ui-audit/vision-providers-refresh")
	}
}
