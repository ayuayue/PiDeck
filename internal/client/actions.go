package client

// The phone build: it connects to a desktop PiDeck server and browses
// its projects, sessions and transcripts. The same package builds the
// desktop; Root picks this screen on iOS and Android (or with
// PIDECK_V2_MOBILE=1 for a preview on a desktop).

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// findSession looks a session up in the last snapshot.
func (a *mobileApp) findSession(id string) (remotewire.Session, bool) {
	for _, p := range a.state.GetUntracked().Projects {
		for _, s := range p.Sessions {
			if s.ID == id {
				return s, true
			}
		}
	}
	return remotewire.Session{}, false
}

// sheetRow is one action in a phone sheet.
func (a *mobileApp) sheetRow(icon func() *core.SVG, label string, tone func() core.Color, press func(), testID string) core.Node {
	colors := ui.ColorsOf(a.cx)
	return core.View{OnPress: func(core.PressEvent) { press() }, Role: core.RoleButton, Label: apptext.T(label), TestID: testID,
		StyleFunc: func() core.Style {
			return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 10, MinHeight: core.Pt(48), Padding: core.Symmetric(0, 8),
				CornerRadius: 8, Transition: viewkit.PressMotion, Active: &core.Style{Background: colors.Pressed()}}
		},
		Children: []core.Node{ui.Icon(icon, 17, tone), ui.Text(apptext.T(label), 14.5, ui.Medium, tone)}}
}

// actionSheet is a session's operations: rename, pin, delete.
func (a *mobileApp) actionSheet() core.Node {
	return ui.Dialog{
		Open: func() bool { return a.actionID.Get() != "" },
		OnOpenChange: func(open bool, _ base.Reason) {
			if !open {
				a.dismissManagement(func() { a.actionID.Set("") })
			}
		},
		TestID: "mobile-actions",
		Style:  core.Style{Width: core.Pct(100), MaxWidth: core.Pt(420)},
		Children: []core.Node{core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			id := a.actionID.Get()
			s, ok := a.findSession(id)
			if !ok {
				return nil
			}
			pinIcon, pinLabel := lucide.Pin, "置顶"
			if s.Pinned {
				pinIcon, pinLabel = lucide.PinOff, "取消置顶"
			}
			rows := []core.Node{
				core.View{Style: core.Style{Padding: core.Symmetric(4, 8), Gap: 2}, Children: []core.Node{
					core.Text{Content: s.Title, MaxLines: 2, EllipsizeMode: core.EllipsizeTail,
						Style: core.Style{FontSize: 14, FontWeight: ui.Semibold, LineHeight: 20}, StyleFunc: ui.Colored(colors.Text)},
					ui.Text(mobileWhen(s.Updated), 10.5, ui.Regular, colors.Faint),
				}},
			}
			if a.manageBusy.Get() {
				rows = append(rows, mobileOperationProgress(cx, apptext.T("正在保存…"), "mobile-pin-progress"))
				return core.View{Style: core.Style{Gap: 2}, Children: rows}
			}
			if a.active.Get() == id {
				rows = append(rows, a.sheetRow(lucide.PanelLeft, apptext.T("回到新建页"), colors.Text, func() {
					a.dismissManagement(func() { a.actionID.Set("") })
					a.closeSession()
				}, "mobile-act-home"))
			}
			rows = append(rows,
				a.sheetRow(lucide.SquarePen, apptext.T("重命名"), colors.Text, func() {
					a.dismissManagement(func() { a.actionID.Set("") })
					a.renameText.Set(s.Title)
					a.renameID.Set(id)
				}, "mobile-act-rename"),
				a.sheetRow(pinIcon, pinLabel, colors.Text, func() { a.setPinned(id, !s.Pinned) }, "mobile-act-pin"),
			)
			if s.External {
				rows = append(rows, core.Text{Content: apptext.T("pi 自己的会话只能在电脑上删除"),
					Style: core.Style{FontSize: 11, Padding: core.Symmetric(8, 8)}, StyleFunc: ui.Colored(colors.Faint)})
			} else {
				rows = append(rows, a.sheetRow(lucide.Trash, "删除会话", colors.Danger, func() {
					a.dismissManagement(func() { a.actionID.Set("") })
					a.deleteID.Set(id)
				}, "mobile-act-delete"))
			}
			return core.View{Style: core.Style{Gap: 2}, Children: append(rows, a.managementError())}
		})},
	}
}

// renameSheet renames the session in renameID.
func (a *mobileApp) renameSheet() core.Node {
	close := func() { a.renameID.Set("") }
	return ui.Dialog{
		Open: func() bool { return a.renameID.Get() != "" },
		OnOpenChange: func(open bool, _ base.Reason) {
			if !open {
				a.dismissManagement(close)
			}
		},
		Title:  apptext.T("重命名会话"),
		TestID: "mobile-rename",
		Style:  core.Style{Width: core.Pct(100), MaxWidth: core.Pt(420)},
		Children: []core.Node{core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			return core.Input{Value: a.renameText.Get, OnChange: a.renameText.Set, Label: apptext.T("会话名字"), TestID: "mobile-rename-input",
				Disabled: a.manageBusy.Get, Placeholder: apptext.T("给这个会话起个名字"), OnSubmit: func(string) { a.saveRename() },
				Style: core.Style{Height: core.Pt(42), Padding: core.Symmetric(0, 10), FontSize: 14, Color: colors.Text(),
					Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(), CornerRadius: 9,
					PlaceholderColor: colors.Faint(), CaretColor: colors.Text(), SelectionColor: colors.Now().Selection}}
		}), a.managementError()},
		Footer: a.managementFooter(apptext.T("保存"), apptext.T("正在保存…"), "mobile-rename-save", a.saveRename, close),
	}
}

// deleteSheet confirms deleting a session from the phone.
func (a *mobileApp) deleteSheet() core.Node {
	close := func() { a.deleteID.Set("") }
	return ui.Dialog{
		Open: func() bool { return a.deleteID.Get() != "" },
		OnOpenChange: func(open bool, _ base.Reason) {
			if !open {
				a.dismissManagement(close)
			}
		},
		Title:       apptext.T("删除会话"),
		Description: apptext.T("会话文件会移到电脑数据目录的 trash 里，需要时可以找回。"),
		TestID:      "mobile-delete",
		Style:       core.Style{Width: core.Pct(100), MaxWidth: core.Pt(420)},
		Children:    []core.Node{a.managementError()},
		Footer: a.managementFooter(apptext.T("删除"), apptext.T("正在删除会话…"), "mobile-delete-yes",
			func() { a.deleteSession(a.deleteID.GetUntracked()) }, close),
	}
}

// newSessionSheet picks the project the new session page starts in.
func (a *mobileApp) newSessionSheet() core.Node {
	return ui.Dialog{
		Open: func() bool { return a.newOpen.Get() },
		OnOpenChange: func(open bool, _ base.Reason) {
			if !open {
				a.newOpen.Set(false)
			}
		},
		Title:  apptext.T("在哪个项目里新建"),
		TestID: "mobile-new",
		Style:  core.Style{Width: core.Pct(100), MaxWidth: core.Pt(420)},
		Children: []core.Node{core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			chosen := a.initProjectPath()
			var rows []core.Node
			for _, p := range a.state.Get().Projects {
				project := p
				on := project.Path == chosen
				row := core.View{OnPress: func(core.PressEvent) {
					a.newOpen.Set(false)
					a.initProject.Set(project.Path)
					a.saveLook()
				}, Role: core.RoleButton, Label: project.Name, TestID: "mobile-new-project",
					StyleFunc: func() core.Style {
						return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 10, MinHeight: core.Pt(46),
							Padding: core.Symmetric(0, 8), CornerRadius: 8, Transition: viewkit.PressMotion,
							Active: &core.Style{Background: colors.Pressed()}}
					},
					Children: []core.Node{
						ui.Icon(lucide.Folder, 17, colors.Muted),
						core.Text{Content: project.Name, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
							Style: core.Style{FlexGrow: 1, FontSize: 14}, StyleFunc: ui.Colored(colors.Text)},
						core.Show{When: func() bool { return on }, Then: func(*core.Scope) core.Node {
							return ui.Icon(lucide.Check, 15, colors.Text)
						}},
					}}
				rows = append(rows, row)
			}
			if len(rows) == 0 {
				rows = append(rows, core.Text{Content: apptext.T("电脑上还没有项目，先添加一个文件夹。"), Style: core.Style{FontSize: 12, Padding: core.Symmetric(8, 6)},
					StyleFunc: ui.Colored(colors.Faint)})
			}
			rows = append(rows, core.View{Style: core.Style{Margin: core.Edges{Top: 6}}, Children: []core.Node{
				a.sheetRow(lucide.FolderPlus, "添加项目…", colors.Accent, func() {
					a.newOpen.Set(false)
					a.addPath.Set("")
					a.addOpen.Set(true)
				}, "mobile-add-project"),
			}})
			return core.View{Style: core.Style{Gap: 2}, Children: rows}
		})},
	}
}

// addProjectSheet asks for a folder to put on the desktop's rail.
func (a *mobileApp) addProjectSheet() core.Node {
	close := func() { a.addOpen.Set(false) }
	return ui.Dialog{
		Open: func() bool { return a.addOpen.Get() },
		OnOpenChange: func(open bool, _ base.Reason) {
			if !open {
				a.dismissManagement(close)
			}
		},
		Title:       apptext.T("添加项目"),
		Description: apptext.T("填电脑上的文件夹路径，和电脑端「添加工作区」是同一件事。"),
		TestID:      "mobile-add-project-sheet",
		Style:       core.Style{Width: core.Pct(100), MaxWidth: core.Pt(420)},
		Children: []core.Node{core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			return core.Input{Value: a.addPath.Get, OnChange: a.addPath.Set, Label: apptext.T("文件夹路径"), TestID: "mobile-add-path",
				Disabled: a.manageBusy.Get, Placeholder: apptext.T("例如 C:/Users/me/project"), OnSubmit: func(string) { a.addProject() },
				Style: core.Style{Height: core.Pt(42), Padding: core.Symmetric(0, 10), FontSize: 13.5, Color: colors.Text(),
					Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(), CornerRadius: 9,
					PlaceholderColor: colors.Faint(), CaretColor: colors.Text(), SelectionColor: colors.Now().Selection}}
		}), a.managementError()},
		Footer: a.managementFooter(apptext.T("添加"), apptext.T("正在保存…"), "mobile-add-yes", a.addProject, close),
	}
}

// removeProjectSheet confirms taking a project off the desktop's rail.
func (a *mobileApp) removeProjectSheet() core.Node {
	close := func() { a.removePath.Set("") }
	return ui.Dialog{
		Open: func() bool { return a.removePath.Get() != "" },
		OnOpenChange: func(open bool, _ base.Reason) {
			if !open {
				a.dismissManagement(close)
			}
		},
		Title:       apptext.T("移除项目"),
		Description: apptext.T("只是从电脑端的侧栏移除，会话文件和项目目录都还在。"),
		TestID:      "mobile-remove-project-sheet",
		Children:    []core.Node{a.managementError()},
		Footer: a.managementFooter(apptext.T("移除"), apptext.T("正在保存…"), "mobile-remove-yes",
			func() { a.changeProject(a.removePath.GetUntracked(), true) }, close),
	}
}

func (a *mobileApp) managementFooter(text, busyLabel, testID string, apply, close func()) []core.Node {
	return []core.Node{
		ui.Button{Text: text, Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: testID,
			Busy: a.manageBusy.Get, BusyLabel: busyLabel, OnPress: apply},
		ui.Button{Text: apptext.T("取消"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
			Disabled: a.manageBusy.Get, OnPress: func() { a.dismissManagement(close) }},
	}
}

func (a *mobileApp) managementError() core.Node {
	return core.Show{When: func() bool { return a.manageErr.Get() != "" }, Then: func(cx *core.Scope) core.Node {
		return a.errorBar(cx, a.manageErr.Get)
	}}
}

func (a *mobileApp) dismissManagement(close func()) {
	if !a.manageBusy.GetUntracked() {
		a.manageErr.Set("")
		close()
	}
}

// addProject applies the add sheet.
func (a *mobileApp) addProject() {
	a.changeProject(strings.TrimSpace(a.addPath.GetUntracked()), false)
}

// changeProject adds or removes a folder on the desktop.
func (a *mobileApp) changeProject(path string, remove bool) {
	if path == "" {
		return
	}
	a.saveManagement(func(client *remoteClient) error { return client.addProject(path, remove) }, func() {
		if remove {
			a.removePath.Set("")
			a.flash(apptext.T("已移除项目"))
		} else {
			a.addOpen.Set(false)
			a.flash(apptext.T("已添加项目"))
		}
	})
}

// startNewSession goes back to the new-session page, which is where a
// session starts: pick a project, write the first line.
func (a *mobileApp) startNewSession() {
	a.openDrawer(false)
	a.closeSession()
}

// saveRename applies the rename sheet.
func (a *mobileApp) saveRename() {
	id := a.renameID.GetUntracked()
	name := strings.TrimSpace(a.renameText.GetUntracked())
	if id == "" || name == "" {
		return
	}
	a.saveManagement(func(client *remoteClient) error { return client.rename(id, name) }, func() {
		a.renameID.Set("")
		if a.active.GetUntracked() == id {
			a.activeTitle.Set(name)
		}
	})
}

// setPinned pins or unpins a session.
func (a *mobileApp) setPinned(id string, pinned bool) {
	if id == "" {
		return
	}
	a.saveManagement(func(client *remoteClient) error { return client.pin(id, pinned) }, func() {
		a.actionID.Set("")
	})
}

// deleteSession removes a session and returns to the list.
func (a *mobileApp) deleteSession(id string) {
	if id == "" {
		return
	}
	a.saveManagement(func(client *remoteClient) error { return client.deleteSession(id) }, func() {
		a.deleteID.Set("")
		if a.active.GetUntracked() == id {
			a.closeSession()
		}
	})
}

func (a *mobileApp) saveManagement(write func(*remoteClient) error, saved func()) {
	client := a.client
	if client == nil || a.manageBusy.GetUntracked() {
		return
	}
	a.manageBusy.Set(true)
	a.manageErr.Set("")
	go func() {
		err := write(client)
		a.cx.Post(func() {
			if a.client != client {
				return
			}
			a.manageBusy.Set(false)
			if err != nil {
				a.manageErr.Set(remoteErrorText(err))
				return
			}
			a.err.Set("")
			saved()
			a.refreshState()
		})
	}()
}
