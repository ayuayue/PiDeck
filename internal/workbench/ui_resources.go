//go:build !js && !android && !ios

package workbench

import (
	"path/filepath"
	"strconv"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) settingsResources() core.Node {
	v := a.resourceBrowser()
	return core.View{Style: ui.FillRest.Merge(core.Style{Gap: 10}), Children: []core.Node{
		ui.Tabs[string]{Variant: ui.TabsUnderline, Value: v.tab.Get, TestID: "resource-tabs", Label: apptext.T("资源类型"),
			OnChange: func(tab string) { v.tab.Set(tab); v.query.Set(""); v.selected.Set(""); v.window.Set(60) },
			OptionsFunc: func() []ui.Option[string] {
				r := a.resources.Get()
				n := len(r.Templates)
				if a.prompts != nil {
					n += len(a.prompts.Get())
				}
				return []ui.Option[string]{
					{Value: "skills", Label: apptext.T("技能"), Icon: lucide.Sparkles, TestID: "resource-tab-skills", Trailing: ui.Textf(func() string { return strconv.Itoa(len(r.Skills)) }, viewkit.PanelMicroSize, ui.Regular, ui.ColorsOf(a.cx).Faint)},
					{Value: "extensions", Label: apptext.T("扩展"), Icon: lucide.Blocks, TestID: "resource-tab-extensions", Trailing: ui.Textf(func() string { return strconv.Itoa(len(mergeResourceExtensions(r.Extensions, r.Packages))) }, viewkit.PanelMicroSize, ui.Regular, ui.ColorsOf(a.cx).Faint)},
					{Value: "prompts", Label: apptext.T("提示词"), Icon: lucide.ScrollText, TestID: "resource-tab-prompts", Trailing: ui.Textf(func() string { return strconv.Itoa(n) }, viewkit.PanelMicroSize, ui.Regular, ui.ColorsOf(a.cx).Faint)},
				}
			}},
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 8}, Children: []core.Node{
			resourceSearch(a.cx, "resource-search", apptext.T("搜索名称或用途"), v.query.Get, func(q string) { v.query.Set(q); v.window.Set(60) }, nil),
			core.Dynamic(func(cx *core.Scope) core.Node { return a.resourceToolbar(cx, v.tab.Get()) }),
		}},
		core.Dynamic(func(cx *core.Scope) core.Node {
			a.settingsTick()
			r := a.resources.Get()
			if a.resourcesLoading.Get() && !a.resourcesLoaded {
				return catalogStatus(cx, true, "", nil)
			}
			var rows []core.Node
			total := 0
			switch v.tab.Get() {
			case "skills":
				rows, total = a.resourceSkillRows(cx, r.Skills)
			case "extensions":
				rows, total = a.resourceExtensionRows(cx, mergeResourceExtensions(r.Extensions, r.Packages))
			case "prompts":
				rows, total = a.resourcePromptRows(cx, r.Templates)
			}
			shown := min(total, v.window.Get())
			if total == 0 {
				label, detail := apptext.T("这里还没有资源"), apptext.T("浏览市场，找到适合你的工具与模板。")
				if strings.TrimSpace(v.query.Get()) != "" {
					label, detail = apptext.T("没有匹配的资源"), apptext.T("试试其他关键词，或清空搜索。")
				}
				rows = append(rows, resourceEmpty(cx, label, detail))
			}
			if total > shown {
				rows = append(rows, ui.Button{Text: apptext.T("加载更多"), TestID: "resource-load-more", Variant: ui.ButtonGhost, Size: ui.SizeSmall,
					OnPress: func() { v.window.Update(func(n int) int { return n + 60 }) }})
			}
			if r.Err != "" {
				rows = append(rows, resourceParagraph(cx, r.Err))
			}
			if v.tab.Get() == "extensions" {
				if v.packagesBusy.Get() {
					rows = append(rows, catalogStatus(cx, true, "", nil))
				}
				if r.PackageErr != "" {
					rows = append(rows, catalogStatus(cx, false, r.PackageErr, a.loadResourcePackages))
				}
			}
			rows = append(rows, core.View{Style: core.Style{Padding: core.Symmetric(12, 8)}, Children: []core.Node{resourceCount(cx, shown, total)}})
			return a.scrollStashFor("settingsResources:"+v.tab.Get()).Bind(cx, core.Scroll{TestID: "settings-page", Style: ui.FillRest,
				Children: []core.Node{core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset, Bottom: 20}}, Children: rows}}})
		}),
		a.resourcePromptDialog(),
	}}
}

func (a *app) resourceToolbar(cx *core.Scope, tab string) core.Node {
	var nodes []core.Node
	switch tab {
	case "skills":
		nodes = append(nodes, ui.Button{Text: apptext.T("技能市场"), TestID: "skill-store-open", Icon: lucide.Store, Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: a.openSkillStore})
	case "extensions":
		nodes = append(nodes, ui.Button{Text: apptext.T("扩展市场"), TestID: "pi-store-open", Icon: lucide.Store, Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: a.openPiExtensionStore})
	case "prompts":
		nodes = append(nodes,
			ui.Button{Text: apptext.T("新建模板"), TestID: "resource-prompt-new", Icon: lucide.Plus, Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: a.openNewResourcePrompt},
			ui.Button{Text: apptext.T("提示词市场"), TestID: "prompt-store-open", Icon: lucide.Store, Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: a.openPromptStore})
	}
	nodes = append(nodes, ui.IconButton{Icon: lucide.FolderOpen, Label: apptext.T("打开目录"), Size: 28, IconSize: viewkit.PanelDetailIconSize, TestID: "resource-open-dir", OnPress: func() {
		dir := extensionsDir()
		switch tab {
		case "skills":
			if dirs := skillsDirs(); len(dirs) > 0 {
				dir = dirs[0]
			}
		case "prompts":
			dir = filepath.Join(piConfigDir(), "prompts")
		}
		a.openResourcesDir(dir)
	}}, ui.IconButton{Icon: lucide.RefreshCw, Label: apptext.T("重新读取"), Size: 28, IconSize: viewkit.PanelDetailIconSize, TestID: "resource-reload", Disabled: a.resourcesLoading.Get,
		OnPress: func() { a.loadResources(true) }})
	if tab == "extensions" && a.piExtUpdateBusy != nil {
		nodes = append(nodes, ui.Button{Text: apptext.T("更新内置扩展"), TestID: "pi-ext-update", Variant: ui.ButtonGhost, Size: ui.SizeSmall, Busy: a.piExtUpdateBusy.Get, OnPress: a.updateBundledPiExtensions})
	}
	return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 4}, Children: nodes}
}

func (a *app) resourceSkillRows(cx *core.Scope, list []skillInfo) ([]core.Node, int) {
	v := a.resourceBrowser()
	var rows []core.Node
	total := 0
	for _, sk := range list {
		if !resourceMatches(v.query.Get(), sk.Name, sk.Description) {
			continue
		}
		total++
		if len(rows) >= v.window.Get() {
			continue
		}
		item := sk
		key := "skill:" + item.Dir
		detail := []core.Node{resourceParagraph(cx, firstNonEmpty(item.Description, item.Error)), resourceParagraph(cx, item.Dir),
			ui.Button{Text: apptext.T("打开技能文件"), Icon: lucide.FileText, Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: func() { a.openSkill(item) }}}
		rows = append(rows, resourceRow(cx, "skill-row", item.Name, firstNonEmpty(item.Description, item.Error), "", lucide.Sparkles,
			v.selected.Get() == key, func() {
				if v.selected.GetUntracked() == key {
					v.selected.Set("")
				} else {
					v.selected.Set(key)
				}
			}, nil, detail))
	}
	return rows, total
}

func (a *app) resourceExtensionRows(cx *core.Scope, list []extensionInfo) ([]core.Node, int) {
	v := a.resourceBrowser()
	colors := ui.ColorsOf(cx)
	acting := ""
	if a.piStoreActing != nil {
		acting = a.piStoreActing.Get()
	}
	var rows []core.Node
	total := 0
	for _, ex := range list {
		if !resourceMatches(v.query.Get(), ex.Source, ex.Name, ex.Description) {
			continue
		}
		total++
		if len(rows) >= v.window.Get() {
			continue
		}
		item := ex
		pkg := piPackage{Source: item.Source, Path: item.Path, Scope: firstNonEmpty(item.Scope, "user"), Name: item.Name, Description: item.Description, Version: item.Version, Homepage: item.Homepage, ProjectDir: item.ProjectDir}
		id := piStoreTestID(item.Bare)
		if item.Scope == "project" {
			id += "-project"
		}
		title := firstNonEmpty(item.Name, piPackageTitle(pkg))
		meta := apptext.T("用户")
		if item.Scope == "project" {
			meta = apptext.T("项目")
		}
		if item.Builtin {
			meta = apptext.T("内置")
		} else if item.Local {
			meta = apptext.T("本地文件")
		}
		if item.Version != "" {
			meta += "  v" + item.Version
		}
		var actions []core.Node
		if item.Toggleable {
			actions = append(actions, ui.Switch{Checked: func() bool { return item.Enabled }, Label: apptext.T("启用 ") + item.Source, Size: ui.SizeSmall,
				TestID: "extension-toggle-" + strings.ReplaceAll(item.Bare, ":", "-"), OnChange: func(on bool) { a.toggleExtension(item.Bare, on) }})
		} else {
			state := apptext.T("自动加载")
			if !item.Enabled {
				state = apptext.T("已停用")
			}
			actions = append(actions, core.Text{Content: state, TestID: "extension-status-" + strings.ReplaceAll(item.Bare, ":", "-"),
				Style: core.Style{FontSize: viewkit.PanelMicroSize}, StyleFunc: ui.Colored(colors.Muted)})
		}
		home := piPackageHomepage(pkg)
		if home != "" {
			actions = append(actions, ui.IconButton{Icon: lucide.ExternalLink, Label: apptext.T("扩展主页"), TestID: "resource-home-" + id, Size: 26, IconSize: 13,
				OnPress: func() { a.cx.OpenURL(home, nil) }})
		}
		if item.Package || (!item.Toggleable && !item.Builtin && !item.Local) {
			actions = append(actions,
				ui.IconButton{Icon: lucide.RefreshCw, Label: apptext.T("更新"), TestID: "resource-update-" + id, Size: 26, IconSize: 13, Disabled: func() bool { return acting != "" }, OnPress: func() { a.updatePiPackage(pkg) }},
				ui.IconButton{Icon: lucide.Trash, Label: apptext.T("卸载"), TestID: "resource-remove-" + id, Size: 26, IconSize: 13, Disabled: func() bool { return acting != "" }, OnPress: func() { a.confirmRemovePiPackage(pkg) }})
		}
		detail := []core.Node{resourceParagraph(cx, item.Description), resourceParagraph(cx, item.Source)}
		if item.Path != "" {
			detail = append(detail, resourceParagraph(cx, item.Path))
		}
		if home != "" {
			detail = append(detail, ui.Button{Text: apptext.T("扩展主页"), Icon: lucide.ExternalLink, Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { a.cx.OpenURL(home, nil) }})
		}
		key := "extension:" + id
		rows = append(rows, resourceRow(cx, "resource-extension-"+id, title, item.Description, meta, lucide.Blocks, v.selected.Get() == key,
			func() {
				if v.selected.GetUntracked() == key {
					v.selected.Set("")
				} else {
					v.selected.Set(key)
				}
			}, actions, detail))
	}
	return rows, total
}
