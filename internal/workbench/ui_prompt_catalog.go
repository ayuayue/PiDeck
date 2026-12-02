//go:build !js && !android && !ios

package workbench

import (
	"sort"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) promptStoreDialog() core.Node {
	v := &a.resourceBrowser().prompts
	return ui.Dialog{Open: a.promptStoreOpen.Get, OnOpenChange: func(open bool, _ base.Reason) {
		if !open {
			a.closePromptStore()
		}
	},
		Title: apptext.T("提示词市场"), TestID: "prompt-store",
		StyleFunc: func() core.Style { return core.Style{Width: a.dialogWidth(viewkit.DialogWideWidth)} },
		Children: []core.Node{core.View{Style: core.Style{Gap: 12, FlexShrink: 1, MinHeight: core.Pt(0)}, Children: []core.Node{
			ui.Tabs[string]{Variant: ui.TabsUnderline, Value: v.source.Get, OnChange: a.loadPromptCatalog, Label: apptext.T("提示词来源"),
				Options: []ui.Option[string]{
					{Value: "official", Label: apptext.T("官方模板"), TestID: "prompt-source-official"},
					{Value: "community", Label: "prompts.chat", TestID: "prompt-source-community"},
					{Value: "chinese", Label: apptext.T("中文在线库"), TestID: "prompt-source-chinese"},
					{Value: "custom", Label: apptext.T("自定义来源"), TestID: "prompt-source-custom"},
				}},
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
				resourceSearch(a.cx, "prompt-store-query", apptext.T("搜索标题、正文或分类"), v.query.Get, func(q string) { v.query.Set(q); v.window.Set(60) }, nil),
				ui.Select[string]{Value: v.category.Get, OnChange: func(cat string) { v.category.Set(cat); v.window.Set(60) },
					Label: apptext.T("提示词分类"), TestID: "prompt-store-category", Style: core.Style{Width: core.Pt(148), FlexShrink: 0, Height: core.Pt(viewkit.PanelFieldHeight)},
					OptionsFunc: func() []ui.Option[string] {
						seen := map[string]bool{}
						for _, p := range a.resourceBrowser().promptItems.Get() {
							if p.Category != "" {
								seen[p.Category] = true
							}
						}
						var cats []string
						for cat := range seen {
							cats = append(cats, cat)
						}
						sort.Strings(cats)
						options := []ui.Option[string]{{Value: "", Label: apptext.T("全部分类")}}
						for _, cat := range cats {
							options = append(options, ui.Option[string]{Value: cat, Label: cat})
						}
						return options
					}},
			}},
			core.Show{When: func() bool { return v.source.Get() == "custom" }, Then: func(cx *core.Scope) core.Node {
				return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
					resourceSearch(cx, "prompt-store-url", apptext.T("索引链接"), a.promptStoreURL.Get, a.promptStoreURL.Set, func(string) { a.loadPromptIndex() }),
					ui.Button{Text: apptext.T("加载"), TestID: "prompt-store-load", Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: a.loadPromptIndex},
				}}
			}},
			core.Dynamic(func(cx *core.Scope) core.Node {
				return catalogStatus(cx, a.promptStoreBusy.Get(), a.promptStoreErr.Get(), func() {
					if v.source.GetUntracked() == "custom" {
						a.loadPromptIndex()
					} else {
						a.loadPromptCatalog(v.source.GetUntracked())
					}
				})
			}),
			core.View{Style: ui.FillRest, StyleFunc: func() core.Style { return core.Style{Height: dialogBodyHeight(a.cx, viewkit.DialogManagerBodyHeight)} }, Children: []core.Node{
				core.Dynamic(func(cx *core.Scope) core.Node { return a.promptCatalogRows(cx) }),
			}},
		}}}, Footer: []core.Node{
			core.Show{When: func() bool { return v.source.Get() == "official" }, Then: func(cx *core.Scope) core.Node {
				return core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6}, Children: []core.Node{
					ui.Button{Text: apptext.T("全部添加到库"), TestID: "prompt-official-import", Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
						Disabled: func() bool { return a.promptStoreBusy.Get() || a.promptStoreInstalling.Get() != "" }, OnPress: a.importOfficialPrompts},
					ui.Button{Text: apptext.T("安装到 pi 提示词"), TestID: "prompt-install-pi", Variant: ui.ButtonGhost, Size: ui.SizeSmall,
						Disabled: func() bool { return a.promptStoreBusy.Get() || a.promptStoreInstalling.Get() != "" }, OnPress: a.installOfficialPromptTemplates},
				}}
			}},
			ui.Button{Text: apptext.T("关闭"), TestID: "prompt-store-close", Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: a.closePromptStore},
		}}
}

func (a *app) promptCatalogRows(cx *core.Scope) core.Node {
	v := &a.resourceBrowser().prompts
	installing := a.promptStoreInstalling.Get()
	var rows []core.Node
	total := 0
	if v.source.Get() == "custom" {
		for _, item := range a.promptStoreList.Get() {
			entry := item
			if !resourceMatches(v.query.Get(), entry.Name, entry.Description, entry.Author) {
				continue
			}
			total++
			if len(rows) >= v.window.Get() {
				continue
			}
			var actions []core.Node
			if a.promptStoreDone[entry.ID] {
				actions = append(actions, resourceBadge(cx, apptext.T("已导入")))
			} else {
				actions = append(actions, ui.Button{Text: apptext.T("导入"), TestID: "prompt-store-install-" + entry.ID, Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
					Busy: func() bool { return installing == entry.ID }, Disabled: func() bool { return installing != "" }, OnPress: func() { a.installPromptPack(entry) }})
			}
			detail := []core.Node{resourceParagraph(cx, entry.Description)}
			if safeResourceURL(entry.URL) {
				detail = append(detail, ui.Button{Text: apptext.T("查看来源"), Icon: lucide.ExternalLink, Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { a.cx.OpenURL(entry.URL, nil) }})
			}
			rows = append(rows, resourceRow(cx, "prompt-store-entry-"+entry.ID, entry.Name, entry.Description, entry.Author, lucide.Library, v.selected.Get() == entry.ID, func() { v.selectItem(entry.ID) }, actions, detail))
		}
	} else {
		inLibrary := map[string]bool{}
		if a.prompts != nil {
			for _, p := range a.prompts.Get() {
				inLibrary[strings.ToLower(p.Title)] = true
			}
		}
		inPi := map[string]bool{}
		if a.resources != nil {
			for _, p := range a.resources.Get().Templates {
				inPi[p.Name] = true
			}
		}
		for _, item := range a.resourceBrowser().promptItems.Get() {
			entry := item
			if v.category.Get() != "" && v.category.Get() != entry.Category {
				continue
			}
			if !resourceMatches(v.query.Get(), entry.Title, entry.Body, entry.Category, strings.Join(entry.Tags, " ")) {
				continue
			}
			total++
			if len(rows) >= v.window.Get() {
				continue
			}
			id := promptCatalogID(entry)
			var actions []core.Node
			if inLibrary[strings.ToLower(entry.Title)] {
				actions = append(actions, resourceBadge(cx, apptext.T("已在库中")))
			} else {
				actions = append(actions, ui.Button{Text: apptext.T("添加到库"), TestID: "prompt-catalog-add-" + id, Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
					Busy: func() bool { return installing == id }, Disabled: func() bool { return installing != "" }, OnPress: func() { a.addCatalogPrompt(entry, false) }})
			}
			detailActions := []core.Node{
				ui.Button{Text: apptext.T("使用提示词"), Icon: lucide.ArrowUpRight, TestID: "prompt-catalog-use-" + id, Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: func() {
					a.closePromptStore()
					a.insertPrompt(promptItem{Title: entry.Title, Body: entry.Body})
					if a.active() != nil {
						a.closePane(paneSettings)
					}
				}},
				ui.Button{Text: apptext.T("复制"), Icon: lucide.Copy, TestID: "prompt-catalog-copy-" + id, Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { a.copyText(entry.Body, "提示词") }},
			}
			if entry.Slug != "" && promptSlugPattern.MatchString(entry.Slug) {
				if inPi[entry.Slug] {
					detailActions = append(detailActions, resourceBadge(cx, apptext.T("已安装到 pi 提示词")))
				} else {
					detailActions = append(detailActions, ui.Button{Text: apptext.T("安装为 /%s", entry.Slug), TestID: "prompt-catalog-pi-" + id, Variant: ui.ButtonGhost, Size: ui.SizeSmall,
						Disabled: func() bool { return installing != "" }, OnPress: func() { a.addCatalogPrompt(entry, true) }})
				}
			}
			detail := []core.Node{resourceBodyPreview(cx, entry.Body), core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6}, Children: detailActions}}
			rows = append(rows, resourceRow(cx, "prompt-catalog-entry-"+id, entry.Title, viewkit.FirstLine(entry.Body, 180), entry.Category, lucide.ScrollText,
				v.selected.Get() == id, func() { v.selectItem(id) }, actions, detail))
		}
	}
	if total == 0 && !a.promptStoreBusy.Get() && a.promptStoreErr.Get() == "" {
		rows = append(rows, resourceEmpty(cx, apptext.T("没有匹配的提示词"), apptext.T("试试其他关键词，或切换资源来源。")))
	}
	if total > v.window.Get() {
		rows = append(rows, ui.Button{Text: apptext.T("加载更多"), TestID: "prompt-store-more", Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { v.window.Update(func(n int) int { return n + 60 }) }})
	}
	rows = append(rows, resourceCount(cx, min(total, v.window.Get()), total))
	return a.scrollStashFor("promptStoreDialog:"+v.source.Get()).Bind(cx, core.Scroll{TestID: "prompt-store-results", Style: ui.FillRest, Children: []core.Node{
		core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset, Bottom: 12}}, Children: rows},
	}})
}
