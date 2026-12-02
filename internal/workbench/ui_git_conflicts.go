//go:build !js && !android && !ios

package workbench

// Resolving a merge's conflicts: keep one side, or stage the file as it is.

import (
	"fmt"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
	uidiff "github.com/nsgo-dev/nsgo/ui/diff"
)

// gitConflictsDialog lists the conflicted paths with the three ways out.
// The surface stays put while the status poll refreshes the list inside it.
func (a *app) gitConflictsDialog() core.Node {
	busy := func() bool { return a.git.busy.Get() != "" }
	return ui.Dialog{
		Open:         a.gitConflictsOpen.Get,
		OnOpenChange: func(open bool, _ base.Reason) { a.gitConflictsOpen.Set(open) },
		Title:        apptext.T("解决冲突"),
		Description:  apptext.T("选择保留哪一边，或手动改好后标记为已解决。"),
		TestID:       "git-conflicts-dialog",
		StyleFunc: func() core.Style {
			return core.Style{Width: a.dialogWidth(), MaxHeight: dialogHeight(a.cx, 560)}
		},
		Children: []core.Node{core.Dynamic(func(cx *core.Scope) core.Node {
			return a.scrollStashFor("gitConflictsDialog:1").Bind(cx, core.Scroll{TestID: "git-conflicts-list", Style: core.Style{FlexShrink: 1, MinHeight: core.Pt(0)}, Children: []core.Node{
				core.View{Style: core.Style{Gap: 2, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: a.gitConflictRows(cx)}}})
		})},
		Footer: []core.Node{
			ui.Button{Text: apptext.T("中止合并…"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "git-abort-merge",
				Disabled: busy, OnPress: a.gitAbortOperation},
			core.View{Style: core.Style{FlexGrow: 1}},
			ui.Button{Text: apptext.T("关闭"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "git-conflicts-close",
				OnPress: func() { a.gitConflictsOpen.Set(false) }},
		},
	}
}

// gitConflictRows is the list: one row per path, and the patch of the one
// the user asked to compare.
func (a *app) gitConflictRows(cx *core.Scope) []core.Node {
	colors := ui.ColorsOf(cx)
	conflicts := a.git.state.Get().conflicts()
	busy := func() bool { return a.git.busy.Get() != "" }
	expanded := a.gitConflictDiffPath.Get()
	var rows []core.Node
	for i, f := range conflicts {
		i, f := i, f
		name, dir := viewkit.SplitGitPath(f.Path)
		button := func(text string, primary bool, press func(), testID string) core.Node {
			variant := ui.ButtonSecondary
			if primary {
				variant = ui.ButtonPrimary
			}
			return ui.Button{Text: text, Variant: variant, Size: ui.SizeSmall, TestID: testID, Disabled: busy, OnPress: press}
		}
		rows = append(rows, core.View{TestID: fmt.Sprintf("git-conflict-%d", i),
			Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 8, MinHeight: core.Pt(40),
				Padding: core.Symmetric(4, 6)},
			Children: []core.Node{
				core.View{Style: core.Style{Width: core.Pt(16), Height: core.Pt(16), CornerRadius: 4, FlexShrink: 0,
					AlignItems: core.AlignCenter, JustifyContent: core.JustifyCenter, Background: ui.Alpha(colors.Danger(), 0.13)},
					Children: []core.Node{ui.Text("U", 9, ui.Semibold, colors.Danger)}},
				core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, FlexBasis: core.Pct(35), MinWidth: core.Pt(0), Gap: 0}, Children: []core.Node{
					core.Text{Content: name, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
						Style: core.Style{FontSize: 11.5, LineHeight: 15}, StyleFunc: ui.Colored(colors.Text)},
					core.Show{When: func() bool { return dir != "" }, Then: func(*core.Scope) core.Node {
						return core.Text{Content: dir, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
							Style: core.Style{FontFamily: viewkit.MonoFont(), FontSize: 9, LineHeight: 12}, StyleFunc: ui.Colored(colors.Faint)}
					}},
				}},
				core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, AlignItems: core.AlignCenter, Gap: 6,
					FlexShrink: 1, MaxWidth: core.Pct(100)}, Children: []core.Node{
					ui.IconButton{Icon: lucide.FileDiff, Label: apptext.T("查看差异"), Tint: colors.Muted, Size: 26, IconSize: 14,
						TestID: fmt.Sprintf("git-diff-%d", i), Selected: func() bool { return a.gitConflictDiffPath.Get() == f.Path },
						Tooltip: func() string {
							if a.gitConflictDiffPath.Get() == f.Path {
								return apptext.T("收起")
							}
							return apptext.T("查看差异")
						},
						OnPress: func() { a.gitToggleConflictDiff(f) }},
					button(apptext.T("用我的版本"), false, func() { a.gitResolveConflict(f, "ours") }, fmt.Sprintf("git-ours-%d", i)),
					button(apptext.T("用对方版本"), false, func() { a.gitResolveConflict(f, "theirs") }, fmt.Sprintf("git-theirs-%d", i)),
					button(apptext.T("标记已解决"), true, func() { a.gitMarkResolved(f) }, fmt.Sprintf("git-resolved-%d", i)),
				}},
			}})
		if expanded == f.Path {
			rows = append(rows, core.Dynamic(func(cx *core.Scope) core.Node { return a.gitConflictDiffPanel(cx) }))
		}
	}
	if len(rows) == 0 {
		rows = append(rows, core.Text{Content: apptext.T("没有需要解决的冲突。"), Style: core.Style{FontSize: 11, Padding: core.All(8)},
			StyleFunc: ui.Colored(colors.Faint)})
	}
	return rows
}

// gitConflictDiffPanel is the expanded path's patch: loading, empty, the
// reason it could not be read, or the diff itself.
func (a *app) gitConflictDiffPanel(cx *core.Scope) core.Node {
	colors := ui.ColorsOf(cx)
	var body core.Node
	switch {
	case a.gitConflictDiffBusy.Get():
		body = core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Padding: core.All(10)},
			Children: []core.Node{ui.Spinner{Size: 13, Label: apptext.T("读取补丁")},
				ui.Text(apptext.T("正在读取补丁…"), 11, ui.Regular, colors.Muted)}}
	default:
		patch := a.gitConflictDiffBody.Get()
		switch {
		case strings.TrimSpace(patch) == "":
			body = core.View{Style: core.Style{Padding: core.All(10)},
				Children: []core.Node{ui.Text(apptext.T("没有可显示的差异"), 11, ui.Regular, colors.Faint)}}
		case strings.HasPrefix(patch, "无法读取"):
			body = core.Text{Content: patch, Style: core.Style{FontSize: 11.5, LineHeight: 16, Padding: core.All(10)}, StyleFunc: ui.Colored(colors.Danger)}
		default:
			body = uidiff.View{Patch: func() string { return patch }, Unified: true, Selectable: true, SoftWrap: true,
				Style: core.Style{FlexGrow: 1, MinHeight: core.Pt(0)}}
		}
	}
	return core.View{TestID: "git-conflict-diff",
		Style: core.Style{Height: core.Pt(220), Margin: core.Edges{Top: 2, Bottom: 6}, CornerRadius: 7,
			Background: colors.Inset(), BorderWidth: 1, BorderColor: colors.Border(), Overflow: core.Hidden},
		Children: []core.Node{body}}
}
