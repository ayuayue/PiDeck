//go:build !js && !android && !ios

package workbench

import (
	"testing"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestSessionActionThemeRoles(t *testing.T) {
	var cx *core.Scope
	var s *session
	screen := nsgotest.Start(t, func(scope *core.Scope) core.Node {
		cx = scope
		cx.SetTheme(viewkit.Theme())
		s = &session{
			status:     core.NewSignal(cx, statusIdle),
			readySig:   core.NewSignal(cx, false),
			runningSig: core.NewSignal(cx, false),
			turns:      core.NewSignalFunc(cx, []turn(nil), nil),
		}
		a := &app{cx: cx}
		return core.View{Children: a.sessionRunMenuItems(func() *session { return s })}
	}, nsgotest.Size(400, 200))
	for _, spec := range builtinThemes() {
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
			t.Run(spec.ID+"/"+mode.name, func(t *testing.T) {
				screen.Post(func() { cx.SetAppearance(mode.appearance) })
				for _, ready := range []bool{false, true} {
					screen.Post(func() {
						s.readySig.Set(ready)
						s.runningSig.Set(ready)
					})
					screen.Settle()
					primary, primaryColor := "启动 Agent", mode.palette.Success
					if ready {
						primary, primaryColor = "重启 Agent", mode.palette.Warning
					}
					info, _ := mode.palette.Color("info")
					for _, action := range []struct {
						label    string
						color    core.Color
						disabled bool
					}{
						{primary, primaryColor, false},
						{"重新读取会话", info, true},
						{"停止当前运行", mode.palette.Danger, !ready},
						{"关闭 Agent", mode.palette.Danger, !ready},
					} {
						row := screen.Find("label:" + apptext.T(action.label))
						if row.Props.Disabled != action.disabled {
							t.Errorf("%s disabled = %v, want %v", action.label, row.Props.Disabled, action.disabled)
						}
						assertActionIconColor(t, row, action.color, mode.palette)
					}
				}
			})
		}
	}
}

func TestActionControlsThemeRoles(t *testing.T) {
	screen, a, _, s := navigationAuditFixture(t, false, func(a *app, _ *workspace, _ *session) core.Node {
		return core.View{Children: []core.Node{
			a.sessionToolbar(), a.terminalHeader(a.cx), a.settingsAddons(),
		}}
	})
	theme := viewkit.Theme()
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
			screen.Post(func() { a.cx.SetAppearance(mode.appearance) })
			for _, ready := range []bool{false, true} {
				screen.Post(func() { s.readySig.Set(ready) })
				screen.Settle()
				primary := mode.palette.Success
				if ready {
					primary = mode.palette.Warning
				}
				info, _ := mode.palette.Color("info")
				for _, action := range []struct {
					selector string
					color    core.Color
				}{
					{"id:session-agent-toggle", primary},
					{"id:session-reload", info},
					{"id:terminal-new", mode.palette.Success},
					{"label:" + apptext.T("清屏"), mode.palette.Warning},
					{"id:terminal-restart", mode.palette.Warning},
					{"id:plugin-reload", mode.palette.Accent},
				} {
					assertActionIconColor(t, screen.Find(action.selector), action.color, mode.palette)
				}
				if got := screen.Find("id:session-reload").Props.Disabled; got == ready {
					t.Errorf("reload disabled = %v, want %v", got, !ready)
				}
				text := screen.Find("id:plugin-reload >> text:" + apptext.T("重新加载"))
				assertSessionStatusColor(t, "plugin reload text", text.TextStyle.Color, mode.palette.Accent, mode.palette, 4.5)
			}
		})
	}
	screen.Post(func() {
		s.agentStopping = true
		s.status.Set(statusWaiting)
	})
	screen.Settle()
	for _, selector := range []string{"id:session-agent-toggle", "id:session-reload"} {
		if !screen.Find(selector).Props.Disabled {
			t.Errorf("%s remains enabled while stopping", selector)
		}
	}
	screen.Post(func() {
		s.agentStopping = false
		s.status.Set(statusIdle)
	})
	screen.Press("id:session-actions")
	screen.Press("id:session-agent-menu")
	assertActionIconColor(t, screen.Find("role:menuitem "+apptext.T("重启 Agent")), theme.Light.Warning, theme.Light)
	assertActionIconColor(t, screen.Find("role:menuitem "+apptext.T("关闭 Agent")), theme.Light.Danger, theme.Light)
}

func assertActionIconColor(t *testing.T, row *nsgotest.View, want core.Color, palette core.Palette) {
	t.Helper()
	painted := false
	var checkIcon func(*nsgotest.View)
	checkIcon = func(view *nsgotest.View) {
		for _, op := range view.Ops {
			if op.Color != 0 {
				painted = true
				assertSessionStatusColor(t, row.Props.Label+" icon", op.Color, want, palette, 3)
			}
		}
		for _, child := range view.Children {
			checkIcon(child)
		}
	}
	checkIcon(row)
	if !painted {
		t.Fatalf("%s has no painted action icon", row.Props.Label)
	}
}
