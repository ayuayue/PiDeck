package client

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

type mobileFileEditor struct {
	project, path string
	request       int
	text          *core.Signal[string]
	open          *core.Signal[bool]
	writable      *core.Signal[bool]
	saving        *core.Signal[bool]
	revision      *core.Signal[string]
	err           *core.Signal[string]
}

func newMobileFileEditor(cx *core.Scope) mobileFileEditor {
	return mobileFileEditor{text: core.NewSignal(cx, ""), open: core.NewSignal(cx, false), writable: core.NewSignal(cx, false),
		saving: core.NewSignal(cx, false), revision: core.NewSignal(cx, ""), err: core.NewSignal(cx, "")}
}

func (e *mobileFileEditor) reset(project, path string) {
	e.project, e.path = project, path
	e.request++
	e.text.Set("")
	e.open.Set(false)
	e.writable.Set(false)
	e.saving.Set(false)
	e.revision.Set("")
	e.err.Set("")
}

func (a *mobileApp) closeFileView() {
	if a.fileEdit.open.GetUntracked() {
		return
	}
	a.fileEdit.reset("", "")
	a.fileBusy.Set(false)
	a.fileOpen.Set(false)
	a.fileTitle.Set("")
	a.fileText.Set("")
	a.fileErr.Set("")
	a.fileFind.Set("")
}

func (a *mobileApp) fileEditorBody(colors ui.Colors) core.Node {
	e := &a.fileEdit
	return core.View{Style: core.Style{Gap: 6, MinHeight: core.Pt(0), FlexShrink: 1}, Children: []core.Node{
		core.Input{Value: e.text.Get, OnChange: e.text.Set, Multiline: true,
			Label: apptext.T("编辑文本"), TestID: "mobile-file-editor", Style: core.Style{Height: core.Pt(300), FlexShrink: 1,
				Padding: core.Symmetric(8, 10), CornerRadius: ui.RadiusControl, FontFamily: viewkit.MonoFont(), FontSize: 13,
				TextAlignVertical: core.TextAlignVerticalTop, Color: colors.Text(), Background: colors.Field()},
			StyleFunc: func() core.Style {
				return core.Style{MinHeight: core.Pt(viewkit.PanelLineHeight*core.Points(max(1, a.cx.Env().FontScale())) + 16)}
			}},
		core.Dynamic(func(*core.Scope) core.Node {
			if e.err.Get() == "" {
				return nil
			}
			return core.Text{ContentFunc: e.err.Get, Style: core.Style{FontSize: 12}, StyleFunc: ui.Colored(colors.Danger)}
		}),
	}}
}

func (a *mobileApp) fileEditorActions() []core.Node {
	e := &a.fileEdit
	button := func(b ui.Button) core.Node {
		if ui.Touch(a.cx) {
			b.Style.Width = core.Pct(100)
		}
		return viewkit.WrappingButton(b)
	}
	if e.open.Get() {
		return []core.Node{
			button(ui.Button{Text: apptext.T("放弃修改"), Variant: ui.ButtonGhost, TestID: "mobile-file-discard", Disabled: e.saving.Get,
				OnPress: func() { e.open.Set(false); e.err.Set("") }}),
			button(ui.Button{Text: apptext.T("保存"), TestID: "mobile-file-save", Busy: e.saving.Get,
				Disabled: func() bool { return !e.writable.Get() }, OnPress: a.submitFileEdit}),
		}
	}
	rows := []core.Node{button(ui.Button{Text: apptext.T("关闭"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "mobile-file-close", OnPress: a.closeFileView})}
	if e.writable.Get() && e.revision.Get() != "" {
		rows = append(rows, button(ui.Button{Text: apptext.T("编辑"), Size: ui.SizeSmall, TestID: "mobile-file-edit", OnPress: func() {
			e.text.Set(strings.ReplaceAll(a.fileText.GetUntracked(), "\r\n", "\n"))
			e.err.Set("")
			e.open.Set(true)
		}}))
	}
	return rows
}

func (a *mobileApp) submitFileEdit() {
	e, client := &a.fileEdit, a.client
	if client == nil || e.saving.GetUntracked() || !e.writable.GetUntracked() {
		return
	}
	draft := e.text.GetUntracked()
	text := draft
	old := a.fileText.GetUntracked()
	if strings.Count(old, "\r\n") > 0 && strings.Count(old, "\r\n") == strings.Count(old, "\n") {
		text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\n", "\r\n")
	}
	if text == old {
		e.open.Set(false)
		return
	}
	request := e.request
	req := remotewire.FileWrite{Project: e.project, Path: e.path, Text: text, Revision: e.revision.GetUntracked()}
	e.err.Set("")
	e.saving.Set(true)
	go func() {
		file, err := client.saveFile(req)
		a.cx.Post(func() {
			if a.client != client || e.request != request {
				return
			}
			e.saving.Set(false)
			if err != nil {
				e.err.Set(remoteErrorText(err))
				return
			}
			e.revision.Set(file.Revision)
			a.fileText.Set(text)
			if e.text.GetUntracked() == draft {
				e.open.Set(false)
			}
		})
	}()
}
