//go:build !js && !android && !ios

package workbench

// The window: a rail of projects and sessions, a bar of session tabs, the
// chat, and a drawer for the session's numbers and the project's files.

import (
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"example.com/pideck/internal/viewkit/brands"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// tabBar is the open sessions, above the chat, and the split panes' tabs
// at its end.
//
// The strip is the window's handle: the tabs scroll when they outgrow it,
// and the run after them drags the window, as a title bar's empty part does.
// A scroll view takes the pointer, so a strip that only scrolled could never
// move the window.
func (a *app) tabBar() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		selection := a.navigationSelection(cx, func() string {
			if a.paneVisible() && !a.filePaneVisible() {
				return ""
			}
			return a.activeID.Get()
		})
		return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0)}, Children: []core.Node{
			core.Scroll{Horizontal: true, HideIndicator: true, TestID: "tab-bar", Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0)}, Children: []core.Node{
				core.View{OnLayout: selection.measureList, Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 4, Padding: core.Symmetric(0, 2)}, Children: []core.Node{
					selection.indicator("session-tab-selection", func() core.Style {
						return core.Style{Background: colors.Surface(), BorderWidth: 1, BorderColor: colors.Border(), CornerRadius: 8}
					}),
					core.Each(a.tabBarEntries, func(entry tabBarEntry) string { return entry.ID }, func(cx *core.Scope, entry func() tabBarEntry, _ func() int) core.Node {
						id := func() string { return entry().ID }
						return core.Group{
							core.Show{When: func() bool { return entry().Divider }, Then: func(cx *core.Scope) core.Node {
								return core.View{TestID: "tab-group-divider",
									Style:     core.Style{Width: core.Pt(1), Height: core.Pt(18), FlexShrink: 0, Margin: core.Symmetric(0, 2)},
									StyleFunc: ui.Filled(ui.ColorsOf(cx).Border)}
							}},
							core.View{OnLayout: selection.measure(id()), Style: core.Style{MinWidth: core.Pt(0)}, Children: []core.Node{a.tab(cx, id)}},
						}
					}),
					hint("新建会话", ui.IconButton{Icon: lucide.Plus, Label: apptext.T("新建会话"), Size: 28, IconSize: 14, OnPress: func() {
						a.newSession(a.activeWS.Get())
					}}),
					// A line keeps the panes' tabs apart from the sessions'.
					core.Show{When: func() bool { return len(a.openPaneIDs()) > 0 }, Then: func(cx *core.Scope) core.Node {
						return core.View{Style: core.Style{Width: core.Pt(1), Height: core.Pt(16), FlexShrink: 0, Margin: core.Symmetric(0, 3)},
							StyleFunc: ui.Filled(ui.ColorsOf(cx).Line)}
					}},
					core.Each(a.openPaneIDs, func(id string) string { return id }, func(cx *core.Scope, id func() string, _ func() int) core.Node {
						def, ok := a.pane(id())
						if !ok {
							return nil
						}
						return a.paneTab(def)
					}),
				}},
			}},
			a.tabsMenu(),
			core.View{TestID: "tab-bar-drag", Desktop: core.DesktopViewProps{WindowDrag: core.WindowDragOn},
				Style: core.Style{FlexGrow: 1, FlexShrink: 1, Height: core.Pct(100), MinWidth: core.Pt(0)}},
			a.sessionToolbar(),
		}}
	})
}

// tab is one open session.
func (a *app) tab(cx *core.Scope, id func() string) core.Node {
	colors := ui.ColorsOf(a.cx)
	sess := func() *session { return a.byID[id()] }
	active := func() bool { return a.activeID.Get() == id() && (!a.paneVisible() || a.filePaneVisible()) }
	pinned := func() bool { return a.isPinnedTab(id()) }
	row := base.ContextMenu{
		Trigger: core.View{
			TestID: "tab",
			Ref:    a.tabRef(id()),
			OnPress: func(event core.PressEvent) {
				a.clearSessionHover()
				if s := sess(); s != nil {
					a.selectSession(s)
					if event.Clicks >= 2 {
						a.fixTab(s.ID)
					}
				}
			},
			Role: core.RoleButton, LabelFunc: func() string { return sess().title.Get() },
			StyleFunc: func() core.Style {
				st := core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 7, Height: core.Pt(30), MaxWidth: a.tabWidth(cx),
					Padding: core.Edges{Left: 10, Right: 6}, CornerRadius: 8, BorderWidth: 1, BorderColor: core.Transparent,
					Transition: a.navigationPressMotion(cx), FocusVisible: ui.FocusRing(cx, -2),
					Hover: &core.Style{Background: colors.Hover()}, Active: &core.Style{Background: colors.Pressed()}}
				if active() {
					st.Hover = &core.Style{Background: core.Transparent}
				}
				return st
			},
			Children: []core.Node{
				a.tabLogo(sess, id),
				core.Show{When: func() bool { return sess().hasAgent() }, Then: func(*core.Scope) core.Node {
					return core.View{TestID: "tab-status-" + id(), StyleFunc: func() core.Style {
						return statusDotStyle(colors, sess())
					}}
				}},
				core.Show{When: pinned, Then: func(cx *core.Scope) core.Node {
					return core.View{TestID: "tab-pin-" + id(), Style: core.Style{FlexShrink: 0},
						Children: []core.Node{ui.Icon(lucide.Pin, 11, ui.ColorsOf(cx).Faint)}}
				}},
				core.Text{ContentFunc: func() string { return sess().title.Get() }, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 13, LineHeight: 18}, StyleFunc: func() core.Style {
						style := core.Style{Color: colors.Text(), FontStyle: core.FontStyleNormal}
						if a.isPreviewTab(id()) {
							style.FontStyle = core.FontStyleItalic
						}
						return style
					}},
				core.Show{When: func() bool { return !pinned() }, Then: func(cx *core.Scope) core.Node {
					return core.View{TestID: "tab-close-" + id(), OnPress: func(core.PressEvent) { a.closeTab(id()) }, Role: core.RoleButton, Label: apptext.T("关闭标签页"),
						StyleFunc: func() core.Style {
							return core.Style{Width: core.Pt(viewkit.PanelActionSize), Height: core.Pt(viewkit.PanelActionSize), FlexShrink: 0,
								CornerRadius: 5, AlignItems: core.AlignCenter, JustifyContent: core.JustifyCenter,
								Transition: viewkit.PressMotion, FocusVisible: ui.FocusRing(cx, -2),
								Hover: &core.Style{Background: colors.Pressed()}, Active: &core.Style{Background: colors.Pressed()}}
						}, Children: []core.Node{ui.Icon(lucide.X, 12, colors.Faint)}}
				}},
			},
		},
		Children:   a.tabMenuItems(id),
		PopupStyle: core.Style{MinWidth: core.Pt(180)},
		PopupStyleFunc: func() core.Style {
			return a.menuCard(a.cx)
		},
	}
	return a.sessionHoverCard(func() *session { return a.byID[id()] }, sessionHoverTab, core.PlaceBottom, row)
}

// tabLogo opens an ACP tab before its title with the agent's own brand, as
// the rail's session rows name it. pi is the default agent and reads without
// a mark, so a session on it gets none; a preset the brand set does not know
// keeps a neutral agent glyph.
func (a *app) tabLogo(s func() *session, id func() string) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		s().uiSeq.Get()
		if s().backend != "acp" {
			return nil
		}
		colors := ui.ColorsOf(cx)
		node := ui.Icon(lucide.Bot, 12, colors.Faint)
		if mark := brands.Mark(s().acpPreset, 12, colors.Muted); mark != nil {
			node = mark
		}
		return core.View{TestID: "tab-logo-" + id(), Style: core.Style{FlexShrink: 0},
			Children: []core.Node{node}}
	})
}

// tabMenuItems is a tab's right-click menu.
func (a *app) tabMenuItems(id func() string) []core.Node {
	sess := func() *session { return a.byID[id()] }
	return append([]core.Node{
		core.Dynamic(func(cx *core.Scope) core.Node {
			label, icon := "固定标签页", lucide.Pin
			if a.isPinnedTab(id()) {
				label, icon = "取消固定", lucide.PinOff
			}
			return a.menuRow(cx, icon, label, "", false, func() { a.togglePinTab(id()) })
		}),
		core.Show{When: func() bool { return !a.isPinnedTab(id()) }, Then: func(*core.Scope) core.Node {
			return a.menuRow(a.cx, lucide.X, "关闭标签页", "", false, func() { a.closeTab(id()) })
		}},
		ui.Submenu{Text: apptext.T("关闭多个标签"), Icon: lucide.PanelsTopLeft, Back: apptext.T("关闭多个标签"), TestID: "session-close-tabs-menu",
			Children: a.tabCloseItems(id)},
		a.menuSeparator(a.cx),
	}, a.sessionMenuItems(sess)...)
}

// tabCloseItems closes several tabs at once, relative to the tab id names:
// by their place in the bar or by the project they belong to.
func (a *app) tabCloseItems(id func() string) []core.Node {
	return []core.Node{
		a.menuRow(a.cx, lucide.X, "关闭其他标签", "", false, func() { a.closeOtherTabs(id()) }),
		a.menuRow(a.cx, lucide.X, "关闭左侧标签", "", false, func() { a.closeTabsLeft(id()) }),
		a.menuRow(a.cx, lucide.X, "关闭右侧标签", "", false, func() { a.closeTabsRight(id()) }),
		a.menuRow(a.cx, lucide.X, "关闭非活动标签", "", false, func() { a.closeInactiveTabs(id()) }),
		a.menuSeparator(a.cx),
		a.menuRow(a.cx, lucide.Folder, "关闭本项目的标签", "", false, func() { a.closeProjectTabs(id(), false) }),
		a.menuRow(a.cx, lucide.Folders, "关闭其他项目的标签", "", false, func() { a.closeProjectTabs(id(), true) }),
		a.menuSeparator(a.cx),
		a.menuRow(a.cx, lucide.X, "关闭全部标签", "", false, func() { a.closeAllTabs() }),
	}
}

// tabsMenu is the bar's own entry to the batch actions, so they do not
// hide behind a right click: closing several tabs, relative to the one in
// front, and the session manager, which archives or deletes many at once.
func (a *app) tabsMenu() core.Node {
	return core.Show{When: func() bool { return len(a.tabs.Get()) > 0 }, Then: func(cx *core.Scope) core.Node {
		id := func() string { return a.activeID.GetUntracked() }
		project := func() *workspace {
			if s := a.byID[id()]; s != nil {
				return a.workspaceFor(s.Target, s.WS)
			}
			return nil
		}
		items := append(a.tabCloseItems(id), a.menuSeparator(a.cx),
			a.menuRow(a.cx, lucide.ListChecks, "会话管理…", "", false, func() { a.openSessionManager(project(), false) }))
		return ui.Menu{Placement: core.PlaceBottom, Align: core.AlignStart, TestID: "tabs-menu",
			Trigger:  ui.Button{Icon: lucide.PanelsTopLeft, Label: apptext.T("管理标签页"), Variant: ui.ButtonGhost, Side: 28, IconSize: 14},
			Children: items}
	}}
}
