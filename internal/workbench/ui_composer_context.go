//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// composerBranchPicker uses the same repository projection and branch actions
// as the drawer, but owns its popup so opening one does not open the other.
func (a *app) composerBranchPicker(s *session) core.Node {
	matches := func() bool {
		t, path := a.git.repo()
		return t.key() == s.Target.key() && samePath(path, s.WS)
	}
	return core.Show{When: func() bool { return a.git.state.Get().IsRepo && matches() }, Then: func(cx *core.Scope) core.Node {
		open := core.NewSignal(cx, false)
		colors := ui.ColorsOf(cx)
		name := func() string { return gitBranchLabel(a.git.state.Get()) }
		disabled := func() bool { return a.git.busy.Get() != "" || !matches() }
		setOpen := func(v bool) {
			open.Set(v && !disabled())
			if open.GetUntracked() {
				a.gitBranches.Set(false)
				a.git.refreshAll()
			}
		}
		trigger := core.View{TestID: "composer-git-branch", Role: core.RoleButton,
			LabelFunc: func() string { return apptext.T("切换分支") + " · " + name() }, Disabled: disabled,
			Tooltip: hintCard(cx, name), OnPress: func(core.PressEvent) { setOpen(!open.GetUntracked()) },
			Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 5, Height: core.Pt(24),
				MinWidth: core.Pt(0), FlexGrow: 1, FlexShrink: 1, Padding: core.Symmetric(0, 7), CornerRadius: 6},
			StyleFunc: func() core.Style {
				if disabled() {
					return core.Style{Cursor: core.CursorDefault}
				}
				return core.Style{Hover: &core.Style{Background: colors.Hover()}, FocusVisible: ui.FocusRing(cx, -2)}
			}, Children: []core.Node{
				ui.Icon(lucide.GitBranch, 12, colors.Muted),
				core.Text{ContentFunc: name, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
					Style: core.Style{FontSize: 12, MinWidth: core.Pt(0), FlexShrink: 1}, StyleFunc: ui.Colored(colors.Muted)},
				ui.Icon(lucide.ChevronDown, 9.5, colors.Faint),
			}}
		picker := a.popoverCard(open, core.PlaceTop, core.AlignStart, 246, trigger, func(cx *core.Scope) core.Node {
			return a.gitBranchMenu(cx, open)
		}, "composer-git-branches-menu")
		picker.Open = func() bool { return open.Get() && matches() }
		picker.OnOpenChange = func(v bool, _ base.Reason) { setOpen(v) }
		picker.Style = core.Style{MinWidth: core.Pt(0), MaxWidth: core.Pt(180), FlexShrink: 1}
		return picker
	}}
}
