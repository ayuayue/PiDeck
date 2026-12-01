package client

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileComposerCompactToolbar(t *testing.T) {
	mobileTouchWidths(t, func(t *testing.T, width core.Points, scale float32) {
		screen := mobileTouchScreen(t, width, scale, func(cx *core.Scope) core.Node {
			a := newMobileApp(cx)
			a.active.Set("s1")
			a.options.Set(remotewire.Options{Backend: "pi", BackendName: "pi", Model: "gpt", Thinking: "high",
				Models: []remotewire.Model{{ID: "gpt", Name: "GPT-6.1 Sol · juzi-mag-route"}}})
			return a.composer(cx)
		})
		assertMobileTouchTargets(t, screen, width, "mobile-backend", "mobile-model", "mobile-thinking", "mobile-image", "mobile-plus", "mobile-send")
		model := screen.Find("id:mobile-model").WindowFrame()
		send := screen.Find("id:mobile-send").WindowFrame()
		if model.Origin.Y+model.Size.Height <= send.Origin.Y {
			t.Fatalf("model and send still occupy separate toolbar rows: model=%v send=%v", model, send)
		}
		if scale == 1 {
			card := screen.Find("id:mobile-composer-card").WindowFrame()
			if card.Size.Height > 116 {
				t.Fatalf("empty composer height=%v, want <=116", card.Size.Height)
			}
		}
		if len(screen.Query("id:mobile-model >> text:GPT-6.1 Sol")) != 1 {
			t.Fatal("model shortcut must show its name without the routing suffix")
		}
		shot(screen, fmt.Sprintf("mobile/compact-composer-%g-font%g", width, scale))
	})
}

func TestMobileComposerPicksBackend(t *testing.T) {
	for _, initial := range []bool{false, true} {
		t.Run(map[bool]string{false: "session", true: "new-session"}[initial], func(t *testing.T) {
			var sessions []remotewire.Session
			if !initial {
				sessions = []remotewire.Session{{ID: "s1", Title: "电脑上的会话", Updated: time.Now().UnixMilli()}}
			}
			desk := newComposerDesktop(t, sessions...)
			var app *nsgotest.App
			desk.open(t, &app)
			if !initial {
				waitApp(app, "id:mobile-session", 10*time.Second)
				app.Press("id:mobile-session")
				waitApp(app, "text:先前的回复", 10*time.Second)
			}
			app.Type("id:mobile-draft", "切换后端保留草稿")
			app.Press("id:mobile-backend")
			waitApp(app, "id:mobile-backend-row >> nth=1", 10*time.Second)
			if len(app.Query("id:mobile-model-search")) != 0 {
				t.Fatal("backend shortcut opened a model list instead of backend choices")
			}
			app.Press("id:mobile-backend-row >> nth=1")
			waitFor(t, app, 10*time.Second, func() bool {
				desk.mu.Lock()
				defer desk.mu.Unlock()
				return desk.backend == "acp:claude"
			})
			waitFor(t, app, 10*time.Second, func() bool {
				return len(app.Query("id:mobile-backend >> text:ACP Claude")) == 1
			})
			if draftValue(app) != "切换后端保留草稿" {
				t.Fatalf("backend selection lost draft: %q", draftValue(app))
			}
			app.Press("id:mobile-backend-row >> nth=0")
			waitFor(t, app, 10*time.Second, func() bool {
				desk.mu.Lock()
				defer desk.mu.Unlock()
				return desk.backend == "pi"
			})
			app.Press("id:mobile-options-close")
			app.Press("id:mobile-model")
			waitApp(app, "id:mobile-model-search", 10*time.Second)
		})
	}
}

func TestMobileBackendPickerScroll(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a := newMobileApp(cx)
		a.active.Set("s1")
		a.options.Set(mobileOptionsFixture())
		return core.View{Children: []core.Node{a.composer(cx), a.optionsSheet()}}
	}, nsgotest.Size(320, 360), nsgotest.Environment(core.Environment{Idiom: core.IdiomPhone, ReduceMotion: true}))
	app.Press("id:mobile-backend")
	if len(app.QueryMounted("id:mobile-model-row")) != 0 || len(app.QueryMounted("id:mobile-level")) != 0 {
		t.Fatal("backend picker is crowded by model or thinking choices")
	}
	for p := app.Find("id:mobile-backend-row >> nth=1"); p != nil; p = p.Parent {
		if p.Events.Has(nsgotest.EventPan) {
			t.Fatal("backend picker ancestor steals native scroll gestures")
		}
	}
	switch nsgotest.Target() {
	case "windows", "macos", "linux", "web":
		// Native desktop Drag sends mouse input; use its actual scroll input.
		app.Scroll("id:mobile-options-scroll", 60)
	default:
		app.Drag("id:mobile-backend-row >> nth=1", core.Point{Y: -60})
	}
	if app.Find("id:mobile-options-scroll").Offset.Y <= 0 {
		t.Fatal("backend picker ignored scroll input")
	}
	app.ScrollIntoView("id:mobile-backend-row >> nth=23")
	last := app.Find("id:mobile-backend-row >> nth=23").WindowFrame()
	if last.Origin.Y < 0 || last.Origin.Y+last.Size.Height > 360 {
		t.Fatalf("last ACP backend is not reachable: %v", last)
	}
	shot(app, "mobile/backend-picker")
}

func TestMobileBackendLockedChoices(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a := newMobileApp(cx)
		a.active.Set("s1")
		a.options.Set(remotewire.Options{Backend: "pi", BackendName: "pi", BackendLocked: true,
			Backends: []remotewire.Backend{{ID: "pi", Name: "pi"}, {ID: "acp:test", Name: "ACP Test"}}})
		return core.View{Children: []core.Node{a.composer(cx), a.optionsSheet()}}
	}, nsgotest.Size(320, 568), nsgotest.Environment(core.Environment{ReduceMotion: true}))
	app.Press("id:mobile-backend")
	app.Find("text:已经开始了：换后端要新建会话")
	if !app.Find("id:mobile-backend-row >> nth=1").Props.Disabled {
		t.Fatal("locked session still offers ACP as an enabled choice")
	}
}
