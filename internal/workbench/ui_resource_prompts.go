//go:build !js && !android && !ios

package workbench

import (
	"path/filepath"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) resourcePromptRows(cx *core.Scope, templates []piPromptTemplate) ([]core.Node, int) {
	v := a.resourceBrowser()
	var rows []core.Node
	total := 0
	for _, template := range templates {
		item := template
		if !resourceMatches(v.query.Get(), item.Name, item.Description, item.Body) {
			continue
		}
		total++
		if len(rows) >= v.window.Get() {
			continue
		}
		key := "template:" + item.File
		detail := []core.Node{resourceParagraph(cx, item.Description), resourceBodyPreview(cx, item.Body), resourceParagraph(cx, item.File),
			core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6}, Children: []core.Node{
				ui.Button{Text: apptext.T("使用模板"), Icon: lucide.ArrowUpRight, Size: ui.SizeSmall, Variant: ui.ButtonSecondary, TestID: "resource-prompt-use-" + piStoreTestID(item.Name),
					OnPress: func() { a.insertResourcePrompt(promptItem{Title: item.Name, Body: "/" + item.Name}) }},
				ui.Button{Text: apptext.T("复制"), Icon: lucide.Copy, Size: ui.SizeSmall, Variant: ui.ButtonGhost, OnPress: func() { a.copyText(item.Body, "提示词") }},
				ui.Button{Text: apptext.T("编辑"), Icon: lucide.Pencil, Size: ui.SizeSmall, Variant: ui.ButtonGhost, TestID: "resource-prompt-edit-" + piStoreTestID(item.Name), OnPress: func() {
					a.closePane(paneSettings)
					a.openEditorFile(filepath.Dir(item.File), item.File)
				}},
			}}}
		rows = append(rows, resourceRow(cx, "resource-prompt-"+piStoreTestID(item.Name), "/"+item.Name, firstNonEmpty(item.Description, viewkit.FirstLine(item.Body, 160)), apptext.T("pi 提示词模板"), lucide.ScrollText,
			v.selected.Get() == key, func() { a.selectResource(key) }, nil, detail))
	}
	if a.prompts != nil {
		for _, prompt := range a.prompts.Get() {
			item := prompt
			if !resourceMatches(v.query.Get(), item.Title, item.Body, item.Category) {
				continue
			}
			total++
			if len(rows) >= v.window.Get() {
				continue
			}
			key := "prompt:" + item.ID
			detail := []core.Node{resourceBodyPreview(cx, item.Body), core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6}, Children: []core.Node{
				ui.Button{Text: apptext.T("使用提示词"), Icon: lucide.ArrowUpRight, Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: func() { a.insertResourcePrompt(item) }},
				ui.Button{Text: apptext.T("复制"), Icon: lucide.Copy, Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { a.copyText(item.Body, "提示词") }},
			}}}
			rows = append(rows, resourceRow(cx, "resource-saved-prompt-"+piStoreTestID(item.ID), item.Title, viewkit.FirstLine(item.Body, 180), item.Category, lucide.BookOpen,
				v.selected.Get() == key, func() { a.selectResource(key) }, nil, detail))
		}
	}
	return rows, total
}

func (a *app) selectResource(key string) {
	selected := a.resourceBrowser().selected
	if selected.GetUntracked() == key {
		selected.Set("")
	} else {
		selected.Set(key)
	}
}

func (a *app) insertResourcePrompt(item promptItem) {
	a.insertPrompt(item)
	if a.active() != nil {
		a.closePane(paneSettings)
	}
}

func resourceBodyPreview(cx *core.Scope, body string) core.Node {
	runes := []rune(body)
	if len(runes) > 6000 {
		body = string(runes[:6000]) + "…"
	}
	return core.Text{Content: body, Selectable: core.SelectableOn, Style: core.Style{FontSize: viewkit.PanelTextSize, LineHeight: viewkit.PanelLineHeight, MaxWidth: core.Pt(680), FlexShrink: 1, MinWidth: core.Pt(0)},
		StyleFunc: ui.Colored(ui.ColorsOf(cx).Text)}
}

func (a *app) resourcePromptDialog() core.Node {
	v := a.resourceBrowser()
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		busy := v.promptBusy.Get()
		field := func(label string, input core.Node) core.Node {
			return core.View{Style: core.Style{Gap: 6}, Children: []core.Node{ui.Text(label, viewkit.PanelCaptionSize, ui.Medium, colors.Text), input}}
		}
		inputStyle := core.Style{Height: core.Pt(viewkit.PanelFieldHeight), Padding: core.Symmetric(0, 10), BorderWidth: 1, BorderColor: colors.FieldBorder(), Background: colors.Field(), Color: colors.Text(), CornerRadius: 7, FontSize: viewkit.PanelTextSize}
		var problem core.Node
		if v.promptErr.Get() != "" {
			problem = core.Text{Content: v.promptErr.Get(), Style: core.Style{FontSize: viewkit.PanelCaptionSize}, StyleFunc: ui.Colored(colors.Danger)}
		}
		return ui.Dialog{Open: v.promptNew.Get, OnOpenChange: func(open bool, _ base.Reason) {
			if !v.promptBusy.GetUntracked() {
				v.promptNew.Set(open)
			}
		},
			Title: apptext.T("新建提示词模板"), TestID: "resource-prompt-dialog", Style: core.Style{Width: a.dialogWidth()},
			NoCloseOnEscape: busy, NoCloseOnBackdropPress: busy,
			Children: []core.Node{core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
				resourceParagraph(cx, apptext.T("保存后可在会话中输入 /名称 调用，正文支持 $ARGUMENTS 和 $1 等参数。")),
				field(apptext.T("命令名称"), core.Input{Value: v.promptName.Get, OnChange: v.promptName.Set, ReadonlyFunc: v.promptBusy.Get, Placeholder: "review", Label: apptext.T("命令名称"), TestID: "resource-prompt-name", AutoFocus: true, Style: inputStyle}),
				field(apptext.T("用途说明"), core.Input{Value: v.promptDesc.Get, OnChange: v.promptDesc.Set, ReadonlyFunc: v.promptBusy.Get, Label: apptext.T("用途说明"), TestID: "resource-prompt-description", Style: inputStyle}),
				field(apptext.T("模板正文"), core.Input{Value: v.promptBody.Get, OnChange: v.promptBody.Set, ReadonlyFunc: v.promptBusy.Get, Multiline: true, Label: apptext.T("模板正文"), TestID: "resource-prompt-body",
					Style: inputStyle.Merge(core.Style{Height: core.Pt(180), Padding: core.All(10), LineHeight: viewkit.PanelLineHeight})}),
				problem,
			}}}, Footer: []core.Node{
				ui.Button{Text: apptext.T("取消"), TestID: "resource-prompt-cancel", Variant: ui.ButtonGhost, Size: ui.SizeSmall, Disabled: func() bool { return busy }, OnPress: func() { v.promptNew.Set(false) }},
				ui.Button{Text: apptext.T("创建模板"), TestID: "resource-prompt-save", Variant: ui.ButtonPrimary, Size: ui.SizeSmall, Disabled: v.promptBusy.Get, Busy: v.promptBusy.Get, OnPress: a.saveNewResourcePrompt},
			}}
	})
}
