package client

// A session's dot follows the process behind it, on the phone and in the
// browser as in the desktop's rail: nothing for a session the desktop has
// never started, blue while its agent comes up and once it is up, amber while
// it works, red when it failed.

import (
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileSessionDotsFollowTheAgent(t *testing.T) {
	now := time.Now().UnixMilli()
	desk := newComposerDesktop(t,
		remotewire.Session{ID: "cold", Title: "没开过的会话", Updated: now},
		remotewire.Session{ID: "starting", Title: "启动中", Status: "starting", Updated: now},
		remotewire.Session{ID: "ready", Title: "启动后空闲", Status: "idle", Updated: now},
		remotewire.Session{ID: "work", Title: "正在运行", Status: "running", Running: true, Updated: now},
		remotewire.Session{ID: "failed", Title: "启动失败", Status: "failed", Updated: now},
	)
	var app *nsgotest.App
	desk.open(t, &app)
	waitApp(app, "id:mobile-session", 15*time.Second)

	theme := viewkit.Theme()
	// Status colors follow the theme: the two appearances carry one each.
	lightInfo, _ := theme.Light.Color("info")
	darkInfo, _ := theme.Dark.Color("info")
	info := func(c core.Color) bool { return c == lightInfo || c == darkInfo }
	warning := func(c core.Color) bool { return c == theme.Light.Warning || c == theme.Dark.Warning }
	red := func(c core.Color) bool { return c == theme.Light.Danger || c == theme.Dark.Danger }
	states := []struct {
		id, title string
		want      func(core.Color) bool
	}{
		{"cold", "没开过的会话", func(c core.Color) bool { return c == 0 }},
		{"starting", "启动中", info},
		{"ready", "启动后空闲", info},
		{"work", "正在运行", warning},
		{"failed", "启动失败", red},
	}
	for _, st := range states {
		dots := app.Query("id:mobile-session-status:" + st.id)
		if len(dots) == 0 {
			t.Fatalf("%s: no status dot in its row", st.title)
		}
		for _, dot := range dots {
			if got := dot.Style.Background; !st.want(got) {
				t.Errorf("%s: dot = %v, want another color", st.title, got)
			}
		}
	}
}
