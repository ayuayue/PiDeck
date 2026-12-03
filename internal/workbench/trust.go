//go:build !js && !android && !ios

package workbench

// Project trust: a folder the user added may hold anything, and the agent
// reads and writes there. Projects from before trust existed, and the
// built-in chat folder, are trusted; a folder added at runtime asks once.

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// trustKey identifies a project across machines.
func trustKey(ws *workspace) string {
	if ws == nil {
		return ""
	}
	return ws.Target.key() + "|" + ws.Path
}

// trustKeysMatch keeps local trust compatible with Windows' case-insensitive
// paths without changing the spelling already stored in config.
func trustKeysMatch(a, b string) bool {
	if a == b {
		return true
	}
	targetA, pathA, okA := strings.Cut(a, "|")
	targetB, pathB, okB := strings.Cut(b, "|")
	if !okA || !okB || targetA != targetB || targetA != "" {
		return false
	}
	return pathKey(pathA) == pathKey(pathB)
}

// projectTrusted reports whether the user allowed agents in a project.
func (a *app) projectTrusted(ws *workspace) bool {
	if ws == nil {
		return true
	}
	if a.projectsRev != nil {
		a.projectsRev.Get()
	}
	key := trustKey(ws)
	for _, v := range a.cfg.TrustedProjects {
		if trustKeysMatch(v, key) {
			return true
		}
	}
	return false
}

// trustProject allows agents to work in a project.
func (a *app) trustProject(ws *workspace) {
	if ws == nil || a.projectTrusted(ws) {
		return
	}
	key := trustKey(ws)
	a.cfg.TrustedProjects = append(a.cfg.TrustedProjects, key)
	if a.st != nil {
		a.st.edit(func(c *config) {
			for _, v := range c.TrustedProjects {
				if trustKeysMatch(v, key) {
					return
				}
			}
			c.TrustedProjects = append(c.TrustedProjects, key)
		})
	}
	if a.projectsRev != nil {
		a.projectsRev.Update(func(n int) int { return n + 1 })
	}
}

// untrustProject revokes a project's trust.
func (a *app) untrustProject(ws *workspace) {
	if ws == nil {
		return
	}
	key := trustKey(ws)
	kept := a.cfg.TrustedProjects[:0]
	for _, v := range a.cfg.TrustedProjects {
		if !trustKeysMatch(v, key) {
			kept = append(kept, v)
		}
	}
	a.cfg.TrustedProjects = kept
	if a.st != nil {
		a.st.edit(func(c *config) {
			var out []string
			for _, v := range c.TrustedProjects {
				if !trustKeysMatch(v, key) {
					out = append(out, v)
				}
			}
			c.TrustedProjects = out
		})
	}
	if a.projectsRev != nil {
		a.projectsRev.Update(func(n int) int { return n + 1 })
	}
}

// toggleProjectTrust flips a project's trust.
func (a *app) toggleProjectTrust(ws *workspace) {
	if ws == nil || ws.Chat {
		return
	}
	if a.projectTrusted(ws) {
		a.untrustProject(ws)
		a.toast(ui.ToastInfo, apptext.T("已撤销信任"), apptext.T("%s：新的消息会先询问。", ws.label()))
		return
	}
	a.trustProject(ws)
	a.toast(ui.ToastSuccess, apptext.T("已信任项目"), ws.label())
}

// askTrust asks before an agent works in an untrusted project, then runs
// the pending action.
func (a *app) askTrust(ws *workspace, then func()) {
	if ws == nil {
		if then != nil {
			then()
		}
		return
	}
	a.trustWS = ws
	a.trustThen = then
	a.trustOpen.Set(true)
}

// confirmTrust trusts the project and runs what was waiting.
func (a *app) confirmTrust() {
	ws := a.trustWS
	then := a.trustThen
	a.trustWS, a.trustThen = nil, nil
	a.trustOpen.Set(false)
	if ws == nil {
		return
	}
	a.trustProject(ws)
	if then != nil {
		then()
	}
}

// trustDialog asks once before an agent works in a new project.
func (a *app) trustDialog() core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		return ui.Dialog{
			Open:         a.trustOpen.Get,
			OnOpenChange: func(open bool, _ base.Reason) { a.trustOpen.Set(open) },
			Title:        apptext.T("信任这个项目？"),
			TestID:       "trust-dialog",
			StyleFunc: func() core.Style {
				return core.Style{Width: a.dialogWidth(420), MaxHeight: dialogHeight(cx, 520)}
			},
			Children: []core.Node{core.Scroll{TestID: "trust-dialog-body", Style: core.Style{FlexShrink: 1, MinHeight: core.Pt(0)},
				Children: []core.Node{core.View{Style: core.Style{Gap: 8, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: []core.Node{
					core.Text{TestID: "trust-dialog-description", ContentFunc: func() string {
						// The pending project is assigned before each opening.
						_ = a.trustOpen.Get()
						name := "这个项目"
						if a.trustWS != nil {
							name = "「" + a.trustWS.label() + "」"
						}
						return apptext.T("pi 会在%s里读写文件、运行命令。只信任你了解的文件夹。", name)
					}, Style: core.Style{FontSize: 12, LineHeight: 18}, StyleFunc: ui.Colored(colors.Text)},
					core.Text{Content: apptext.T("信任后可以随时在项目右键菜单里撤销。"), TestID: "trust-dialog-help",
						Style: core.Style{FontSize: 11, LineHeight: 16}, StyleFunc: ui.Colored(colors.Faint)},
				}}},
			}},
			Footer: []core.Node{
				viewkit.WrappingButton(ui.Button{Text: apptext.T("取消"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "trust-cancel",
					OnPress: func() { a.trustOpen.Set(false) }}),
				viewkit.WrappingButton(ui.Button{Text: apptext.T("信任并继续"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "trust-ok",
					OnPress: a.confirmTrust}),
			},
		}
	})
}

// trustBar keeps the trust decision visible without joining a warning
// banner to the composer's card.
func (a *app) trustBar(s *session) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		ws := a.workspaceFor(s.Target, s.WS)
		if ws == nil || a.projectTrusted(ws) {
			return nil
		}
		colors := ui.ColorsOf(cx)
		return core.View{TestID: "trust-bar", StyleFunc: func() core.Style {
			return core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 8, MinWidth: core.Pt(0), FlexShrink: 0,
				Padding: core.Symmetric(4, 12), Margin: core.Edges{Bottom: 8}, CornerRadius: ui.RadiusControl,
				// Match the reading paper, but keep it opaque: a scrolled
				// reply must not show through the notice on a wallpaper.
				Background: ui.Mix(ui.Alpha(colors.Surface(), 1), ui.Alpha(colors.Inset(), 1), 0.45)}
		}, Children: []core.Node{
			ui.Icon(lucide.ShieldAlert, 13, colors.Warn),
			// Wrap the action before it squeezes the explanation into a narrow column.
			core.Text{Content: apptext.T("这个项目还没有被信任，pi 会在里面读写文件。"), TestID: "trust-message",
				Style: core.Style{FlexGrow: 1, FlexShrink: 1, FlexBasis: core.Pct(50), MinWidth: core.Pt(0), FontSize: 12, LineHeight: 18}, StyleFunc: ui.Colored(colors.Muted)},
			viewkit.WrappingButton(ui.Button{Text: apptext.T("信任"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "trust-project",
				OnPress: func() {
					a.trustProject(ws)
					if s.nativeAgentSession() {
						a.resumeACPSession(s)
					}
				}}),
		}}
	})
}
