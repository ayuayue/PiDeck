package client

import (
	"testing"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileSessionStatusThemeRoles(t *testing.T) {
	states := []struct {
		session remotewire.Session
		role    string
	}{
		{remotewire.Session{ID: "cold"}, ""},
		{remotewire.Session{ID: "unknown", Status: "unknown"}, ""},
		{remotewire.Session{ID: "starting", Status: "starting"}, "info"},
		{remotewire.Session{ID: "ready", Status: "idle"}, "info"},
		{remotewire.Session{ID: "running", Status: "running", Running: true}, "warning"},
		{remotewire.Session{ID: "waiting", Status: "waiting"}, "warning"},
		{remotewire.Session{ID: "approval", Status: "idle", Ask: &remotewire.Ask{}}, "warning"},
		{remotewire.Session{ID: "failed", Status: "failed"}, "danger"},
	}
	var cx *core.Scope
	theme := viewkit.Theme()
	screen := nsgotest.Start(t, func(scope *core.Scope) core.Node {
		cx = scope
		cx.SetTheme(theme)
		cx.SetAppearance(core.AppearanceLight)
		a := &mobileApp{cx: cx, active: core.NewSignal(cx, "")}
		var rows []core.Node
		for _, state := range states {
			rows = append(rows, core.View{TestID: "status-" + state.session.ID,
				Children: []core.Node{a.mobileSessionRow(cx, state.session)}})
		}
		return core.View{Children: rows}
	}, nsgotest.Size(390, 700))
	initialDot := screen.Find("id:mobile-session-status:ready").ID
	for _, mode := range []struct {
		name       string
		appearance core.Appearance
		palette    core.Palette
	}{
		{"light", core.AppearanceLight, theme.Light},
		{"dark", core.AppearanceDark, theme.Dark},
		{"light-again", core.AppearanceLight, theme.Light},
	} {
		t.Run(mode.name, func(t *testing.T) {
			screen.Post(func() { cx.SetAppearance(mode.appearance) })
			screen.Settle()
			for _, state := range states {
				dot := screen.Find("id:mobile-session-status:" + state.session.ID)
				var want core.Color
				if state.role != "" {
					var ok bool
					want, ok = mode.palette.Color(state.role)
					if !ok {
						t.Fatalf("missing palette role %s", state.role)
					}
				}
				if got := dot.Style.Background; got != want {
					t.Errorf("%s dot = %v, want theme role %v", state.session.ID, got, want)
				}
				label := ""
				if state.session.Running {
					label = apptext.T("运行中")
				} else if state.session.Ask != nil {
					label = apptext.T("待确认")
				}
				if label != "" {
					text := screen.Find("id:status-" + state.session.ID + " >> text:" + label)
					if got := text.TextStyle.Color; got != mode.palette.Warning {
						t.Errorf("%s text = %v, want warning %v", state.session.ID, got, mode.palette.Warning)
					}
				}
			}
			if got := screen.Find("id:mobile-session-status:ready").ID; got != initialDot {
				t.Errorf("status view rebuilt: got %v, want %v", got, initialDot)
			}
		})
	}
}
