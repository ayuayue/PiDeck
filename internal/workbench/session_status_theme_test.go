//go:build !js && !android && !ios

package workbench

import (
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestSessionStatusThemeRoles(t *testing.T) {
	var cx *core.Scope
	var s *session
	screen := nsgotest.Start(t, func(scope *core.Scope) core.Node {
		cx = scope
		cx.SetTheme(viewkit.Theme())
		a := &app{cx: cx, overviewMore: core.NewSignal(cx, "")}
		s = &session{
			ID: "status", WS: "project",
			title:    core.NewSignal(cx, "status test"),
			status:   core.NewSignal(cx, statusIdle),
			readySig: core.NewSignal(cx, false),
			updated:  core.NewSignal(cx, time.Time{}),
		}
		colors := ui.ColorsOf(cx)
		return core.View{Children: []core.Node{
			core.View{TestID: "status-overview", Children: []core.Node{a.overviewHead(cx, s)}},
			core.View{TestID: "status-hover", Children: []core.Node{a.sessionHoverStateRow(cx, s, colors)}},
			a.activityRow(activityItem{session: s, running: true}, colors),
			a.activityRow(activityItem{session: s, waiting: 1}, colors),
		}}
	}, nsgotest.Size(600, 600))
	initialDot := screen.Find("id:overview-status").ID
	states := []struct {
		name   string
		status sessionStatus
		ready  bool
		role   string
		live   bool
	}{
		{"cold", statusIdle, false, "faint", false},
		{"starting", statusStarting, false, "info", true},
		{"ready", statusIdle, true, "info", true},
		{"running", statusRunning, true, "warning", true},
		{"waiting", statusWaiting, true, "warning", true},
		{"failed", statusFailed, false, "danger", true},
	}
	for _, spec := range builtinThemes() {
		t.Run(spec.ID, func(t *testing.T) {
			theme := viewkit.Theme()
			applyRoles(&theme.Light, spec.Light)
			applyRoles(&theme.Dark, spec.Dark)
			screen.Post(func() { cx.SetTheme(theme) })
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
					for _, state := range states {
						t.Run(state.name, func(t *testing.T) {
							var label string
							screen.Post(func() {
								s.status.Set(state.status)
								s.readySig.Set(state.ready)
								label = sessionStateText(s)
							})
							screen.Settle()
							want, ok := mode.palette.Color(state.role)
							if !ok {
								t.Fatalf("missing palette role %s", state.role)
							}
							for _, area := range []struct{ root, dot string }{
								{"status-overview", "overview-status"},
								{"status-hover", "session-hover-status"},
							} {
								text := screen.Find("id:" + area.root + " >> text:" + label)
								assertSessionStatusColor(t, area.root+" text", text.TextStyle.Color, want, mode.palette, 4.5)
								dot := screen.Find("id:" + area.dot)
								if state.live {
									assertSessionStatusColor(t, area.root+" dot", dot.Style.Background, want, mode.palette, 3)
								} else if dot.Style.Background != 0 {
									t.Errorf("%s: cold session paints a dot", area.root)
								}
							}
							if got := screen.Find("id:overview-status").ID; got != initialDot {
								t.Errorf("status view rebuilt: got %v, want %v", got, initialDot)
							}
						})
					}
					for _, activity := range []struct{ id, label string }{
						{"activity-running-status", apptext.T("正在运行")},
						{"activity-waiting-status", apptext.T("需要确认")},
					} {
						row := screen.Find("id:" + activity.id)
						if len(row.Children) == 0 {
							t.Fatalf("%s has no status icon", activity.id)
						}
						painted := false
						for _, op := range row.Children[0].Ops {
							if op.Color == 0 {
								continue
							}
							painted = true
							assertSessionStatusColor(t, activity.id+" icon", op.Color, mode.palette.Warning, mode.palette, 3)
						}
						if !painted {
							t.Fatalf("%s has no painted status icon", activity.id)
						}
						badge := screen.Find("id:" + activity.id + " >> text:" + activity.label)
						assertSessionStatusColor(t, activity.id+" text", badge.TextStyle.Color, mode.palette.TextMuted, mode.palette, 4.5)
					}
				})
			}
		})
	}
}

func assertSessionStatusColor(t *testing.T, name string, got, want core.Color, palette core.Palette, minimum float64) {
	t.Helper()
	if got != want {
		t.Errorf("%s color = %v, want theme role %v", name, got, want)
	}
	for _, role := range []string{"background", "inset", "surface", "raised", "field", "surfaceHover", "surfacePressed"} {
		background, ok := palette.Color(role)
		if !ok {
			t.Fatalf("missing surface role %s", role)
		}
		if ratio := themeContrast(got, background); ratio < minimum {
			t.Errorf("%s on %s contrast = %.2f, want >= %.1f", name, role, ratio, minimum)
		}
	}
}
