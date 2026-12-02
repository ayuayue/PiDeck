//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func piStoreTestID(source string) string {
	return strings.NewReplacer(":", "-", "/", "-", "@", "-", "\\", "-", " ", "-").Replace(source)
}

func piPackageInstalled(installed []piPackage, item piCatalogItem) bool {
	for _, pkg := range installed {
		if strings.EqualFold(pkg.Source, item.InstallSource) || strings.EqualFold(npmPackageName(pkg.Source), item.Name) && npmPackageName(pkg.Source) != "" {
			return true
		}
	}
	return false
}

func (a *app) piExtensionStoreDialog() core.Node {
	v := &a.resourceBrowser().ext
	return ui.Dialog{Open: a.piStoreOpen.Get, OnOpenChange: func(open bool, _ base.Reason) {
		if !open {
			a.closePiExtensionStore()
		}
	},
		Title: apptext.T("扩展市场"), TestID: "pi-store",
		StyleFunc: func() core.Style { return core.Style{Width: a.dialogWidth(viewkit.DialogWideWidth)} },
		Children: []core.Node{core.View{Style: core.Style{Gap: 12, FlexShrink: 1, MinHeight: core.Pt(0)}, Children: []core.Node{
			ui.Tabs[string]{Variant: ui.TabsUnderline, Value: v.source.Get, Label: apptext.T("扩展列表"), TestID: "pi-store-tabs",
				OnChange: func(tab string) { v.source.Set(tab); v.selected.Set("") }, Options: []ui.Option[string]{
					{Value: "browse", Label: apptext.T("发现扩展"), TestID: "pi-store-browse"},
					{Value: "installed", Label: apptext.T("已安装"), TestID: "pi-store-installed-tab"},
				}},
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
				resourceSearch(a.cx, "pi-store-query", apptext.T("搜索 pi.dev 扩展"), a.piStoreQuery.Get, a.piStoreQuery.Set, func(string) { a.searchPiCatalog() }),
				ui.Button{Text: apptext.T("搜索"), TestID: "pi-store-search", Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: func() { v.source.Set("browse"); a.searchPiCatalog() }},
			}},
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 8}, Children: []core.Node{
				ui.Switch{Checked: a.piStoreLocal.Get, Label: apptext.T("安装到当前项目"), TestID: "pi-store-local", Size: ui.SizeSmall,
					Disabled: func() bool { return a.piStoreProjectDir() == "" || a.piStoreActing.Get() != "" },
					OnChange: func(on bool) { a.piStoreLocal.Set(on); a.loadPiInstalled() }},
				ui.Text(apptext.T("安装到当前项目"), viewkit.PanelCaptionSize, ui.Regular, ui.ColorsOf(a.cx).Muted),
				core.Text{ContentFunc: func() string {
					if dir := a.piStoreProjectDir(); dir != "" {
						return shortPath(dir, 42)
					}
					return apptext.T("没有打开项目")
				}, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle, Style: core.Style{FontSize: viewkit.PanelMicroSize, FlexShrink: 1, MinWidth: core.Pt(0)}, StyleFunc: ui.Colored(ui.ColorsOf(a.cx).Faint)},
			}},
			core.Dynamic(func(cx *core.Scope) core.Node {
				if v.source.Get() == "installed" {
					return catalogStatus(cx, false, a.piStoreInstalledErr.Get(), a.loadPiInstalled)
				}
				return catalogStatus(cx, a.piStoreBusy.Get(), a.piStoreErr.Get(), a.searchPiCatalog)
			}),
			core.View{Style: ui.FillRest, StyleFunc: func() core.Style { return core.Style{Height: dialogBodyHeight(a.cx, viewkit.DialogManagerBodyHeight)} }, Children: []core.Node{
				core.Dynamic(func(cx *core.Scope) core.Node { return a.piCatalogRows(cx) }),
			}},
			core.Dynamic(func(cx *core.Scope) core.Node {
				if v.source.Get() != "browse" || a.piStoreLast.Get() <= 1 {
					return nil
				}
				page, last := a.piStorePage.Get(), a.piStoreLast.Get()
				return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, JustifyContent: core.JustifySpaceBetween, Gap: 8}, Children: []core.Node{
					ui.Button{Text: apptext.T("上一页"), TestID: "pi-store-prev", Variant: ui.ButtonGhost, Size: ui.SizeSmall, Disabled: func() bool { return a.piStoreBusy.Get() || page <= 1 }, OnPress: func() { a.loadPiCatalog(page - 1) }},
					ui.Text(apptext.T("第 %d / %d 页", page, last), viewkit.PanelCaptionSize, ui.Regular, ui.ColorsOf(cx).Muted),
					ui.Button{Text: apptext.T("下一页"), TestID: "pi-store-next", Variant: ui.ButtonGhost, Size: ui.SizeSmall, Disabled: func() bool { return a.piStoreBusy.Get() || page >= last }, OnPress: func() { a.loadPiCatalog(page + 1) }},
				}}
			}),
		}}}, Footer: []core.Node{
			core.Show{When: func() bool { return v.source.Get() == "installed" && len(a.piStoreInstalled.Get()) > 0 }, Then: func(*core.Scope) core.Node {
				return ui.Button{Text: apptext.T("更新全部"), TestID: "pi-store-update-all", Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
					Busy: func() bool { return a.piStoreActing.Get() == "update" }, Disabled: func() bool { return a.piStoreActing.Get() != "" }, OnPress: a.confirmUpdatePiPackages}
			}},
			ui.Button{Text: apptext.T("关闭"), TestID: "pi-store-close", Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: a.closePiExtensionStore},
		}}
}

func (a *app) piCatalogRows(cx *core.Scope) core.Node {
	v := &a.resourceBrowser().ext
	installed, acting := a.piStoreInstalled.Get(), a.piStoreActing.Get()
	var rows []core.Node
	if v.source.Get() == "installed" {
		for _, pkg := range installed {
			p := pkg
			if !resourceMatches(a.piStoreQuery.Get(), piPackageTitle(p), p.Source, p.Description) {
				continue
			}
			id := piStoreTestID(p.Source)
			if p.Scope == "project" {
				id += "-project"
			}
			meta := apptext.T("用户")
			if p.Scope == "project" {
				meta = apptext.T("项目")
			}
			if p.Version != "" {
				meta += "  v" + p.Version
			}
			home := piPackageHomepage(p)
			actions := []core.Node{
				ui.Button{Text: apptext.T("更新"), TestID: "pi-store-update-" + id, Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
					Busy: func() bool { return acting == "update:"+p.Source }, Disabled: func() bool { return acting != "" }, OnPress: func() { a.updatePiPackage(p) }},
				ui.IconButton{Icon: lucide.Trash, Label: apptext.T("卸载"), TestID: "pi-store-remove-" + id, Size: 28, IconSize: 14,
					Disabled: func() bool { return acting != "" }, OnPress: func() { a.confirmRemovePiPackage(p) }},
			}
			if home != "" {
				actions = append([]core.Node{ui.IconButton{Icon: lucide.ExternalLink, Label: apptext.T("扩展主页"), TestID: "pi-store-home-" + id, Size: 28, IconSize: 14, OnPress: func() { a.cx.OpenURL(home, nil) }}}, actions...)
			}
			detail := []core.Node{resourceParagraph(cx, p.Description), resourceParagraph(cx, p.Source), resourceParagraph(cx, p.Path)}
			rows = append(rows, resourceRow(cx, "pi-store-installed-"+id, piPackageTitle(p), p.Description, meta, lucide.Blocks,
				v.selected.Get() == id, func() { v.selectItem(id) }, actions, detail))
		}
	} else {
		for _, entry := range a.piStoreList.Get() {
			it := entry
			id := piStoreTestID(it.Name)
			meta := firstNonEmpty(it.Author, "pi.dev")
			for _, kind := range it.Types {
				meta += "  " + piCatalogKind(kind)
			}
			if it.Downloads > 0 {
				meta += "  " + apptext.T("%s 次下载", catalogMetric(it.Downloads))
			}
			actions := []core.Node{ui.IconButton{Icon: lucide.ExternalLink, Label: apptext.T("扩展主页"), TestID: "pi-store-open-" + id, Size: 28, IconSize: 14, OnPress: func() {
				if safeResourceURL(it.PageURL) {
					a.cx.OpenURL(it.PageURL, nil)
				}
			}}}
			if piPackageInstalled(installed, it) {
				actions = append(actions, resourceBadge(cx, apptext.T("已安装")))
			} else {
				actions = append(actions, ui.Button{Text: apptext.T("安装"), TestID: "pi-store-install-" + id, Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
					Busy: func() bool { return acting == it.InstallSource }, Disabled: func() bool { return acting != "" || it.InstallSource == "" }, OnPress: func() { a.confirmInstallPiPackage(it) }})
			}
			detail := []core.Node{resourceParagraph(cx, it.Description), resourceParagraph(cx, it.InstallSource)}
			if it.Updated > 0 {
				detail = append(detail, resourceParagraph(cx, apptext.T("更新日期：%s", time.UnixMilli(it.Updated).Format("2006-01-02"))))
			}
			rows = append(rows, resourceRow(cx, "pi-store-row-"+id, it.Name, it.Description, meta, lucide.Blocks,
				v.selected.Get() == it.Name, func() { v.selectItem(it.Name) }, actions, detail))
		}
	}
	if len(rows) == 0 && !a.piStoreBusy.Get() {
		rows = append(rows, resourceEmpty(cx, apptext.T("没有找到扩展"), apptext.T("试试其他关键词，或切换到已安装列表。")))
	}
	if total := v.total.Get(); total > 0 && v.source.Get() == "browse" {
		rows = append(rows, resourceParagraph(cx, apptext.T("共 %d 项，来源 pi.dev", total)))
	}
	return a.scrollStashFor("piExtensionStoreDialog:"+v.source.Get()).Bind(cx, core.Scroll{TestID: "pi-store-results", Style: ui.FillRest, Children: []core.Node{
		core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset, Bottom: 12}}, Children: rows},
	}})
}

func piCatalogKind(kind string) string {
	switch kind {
	case "extension":
		return apptext.T("扩展")
	case "skill":
		return apptext.T("技能")
	case "theme":
		return apptext.T("主题")
	case "prompt", "prompt-template":
		return apptext.T("提示词")
	default:
		return kind
	}
}
