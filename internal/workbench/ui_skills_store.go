//go:build !js && !android && !ios

package workbench

import (
	"context"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) openSkillStore() {
	v := a.resourceBrowser()
	a.skillStoreOpen.Set(true)
	if len(a.skillStoreList.GetUntracked()) > 0 || a.skillStoreBusy.GetUntracked() {
		return
	}
	a.skillStoreURL.Set(a.cfg.SkillIndexURL)
	if safeResourceURL(a.cfg.SkillIndexURL) {
		v.skills.source.Set("custom")
		a.loadSkillIndex()
	} else {
		a.searchSkillsCatalog("")
	}
}

func (a *app) closeSkillStore() {
	v := a.resourceBrowser()
	v.skills.stop()
	a.skillStoreBusy.Set(false)
	a.skillStoreOpen.Set(false)
}

func (a *app) searchSkillsCatalog(query string) {
	query = strings.TrimSpace(query)
	if query == "" {
		query = "coding"
	}
	a.resourceBrowser().skills.source.Set("online")
	a.readSkillCatalog("https://skills.sh/api/search?q="+url.QueryEscape(query)+"&limit=50", false)
}

func (a *app) loadSkillIndex() {
	rawURL := strings.TrimSpace(a.skillStoreURL.GetUntracked())
	if rawURL == "" {
		a.skillStoreErr.Set(apptext.T("先填一个索引链接"))
		return
	}
	a.resourceBrowser().skills.source.Set("custom")
	a.readSkillCatalog(rawURL, true)
}

func (a *app) readSkillCatalog(rawURL string, remember bool) {
	v := &a.resourceBrowser().skills
	v.stop()
	gen := v.gen
	lifetime := a.lifetime
	if lifetime == nil {
		lifetime = context.Background()
	}
	ctx, cancel := context.WithTimeout(lifetime, 30*time.Second)
	v.cancel = cancel
	a.skillStoreBusy.Set(true)
	a.skillStoreErr.Set("")
	go func() {
		defer cancel()
		list, err := fetchSkillIndexContext(ctx, rawURL)
		installed := make(map[string]bool, len(list))
		for _, entry := range list {
			installed[entry.ID] = skillInstalled(entry.ID)
		}
		a.cx.Post(func() {
			if gen != v.gen || !a.skillStoreOpen.GetUntracked() {
				return
			}
			a.skillStoreBusy.Set(false)
			if err != nil {
				a.skillStoreErr.Set(err.Error())
				return
			}
			a.skillStoreDone = installed
			v.selected.Set("")
			v.window.Set(60)
			a.skillStoreList.Set(list)
			if remember {
				a.cfg.SkillIndexURL = rawURL
				if a.st != nil {
					a.st.edit(func(c *config) { c.SkillIndexURL = rawURL })
				}
			}
		})
	}()
}

func (a *app) installSkillEntry(e skillIndexEntry) {
	if a.skillStoreInstalling.GetUntracked() != "" || a.skillStoreDone[e.ID] {
		return
	}
	a.skillStoreInstalling.Set(e.ID)
	go func() {
		path, err := installSkill(e)
		a.cx.Post(func() {
			a.skillStoreInstalling.Set("")
			if err != nil {
				a.toast(ui.ToastError, "安装技能失败", err.Error())
				return
			}
			if a.skillStoreDone == nil {
				a.skillStoreDone = map[string]bool{}
			}
			a.skillStoreDone[e.ID] = true
			a.loadResources(true)
			a.toastAction(ui.ToastSuccess, "已安装技能", e.Name, "打开", func() { a.openEditorFile(filepath.Dir(path), path) })
		})
	}()
}

func (a *app) skillStoreDialog() core.Node {
	v := &a.resourceBrowser().skills
	return ui.Dialog{Open: a.skillStoreOpen.Get, OnOpenChange: func(open bool, _ base.Reason) {
		if !open {
			a.closeSkillStore()
		}
	},
		Title: apptext.T("技能市场"), TestID: "skill-store",
		StyleFunc: func() core.Style { return core.Style{Width: a.dialogWidth(viewkit.DialogWideWidth)} },
		Children: []core.Node{core.View{Style: core.Style{Gap: 12, FlexShrink: 1, MinHeight: core.Pt(0)}, Children: []core.Node{
			ui.Tabs[string]{Variant: ui.TabsUnderline, Label: apptext.T("技能来源"), Value: v.source.Get,
				OnChange: func(source string) {
					v.source.Set(source)
					v.query.Set("")
					v.selected.Set("")
					if source == "online" {
						a.searchOnlineSkills()
					} else {
						v.stop()
						a.skillStoreBusy.Set(false)
						a.skillStoreList.Set(nil)
						a.skillStoreErr.Set("")
					}
				}, Options: []ui.Option[string]{
					{Value: "online", Label: "skills.sh", TestID: "skill-store-online"},
					{Value: "custom", Label: apptext.T("自定义来源"), TestID: "skill-store-custom"},
				}},
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
				resourceSearch(a.cx, "skill-store-query", apptext.T("搜索技能"), v.query.Get, func(q string) { v.query.Set(q); v.window.Set(60) }, func(string) {
					if v.source.GetUntracked() == "online" {
						a.searchOnlineSkills()
					}
				}),
				core.Show{When: func() bool { return v.source.Get() == "online" }, Then: func(*core.Scope) core.Node {
					return ui.Button{Text: apptext.T("搜索"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "skill-store-search", OnPress: a.searchOnlineSkills}
				}},
			}},
			core.Show{When: func() bool { return v.source.Get() == "custom" }, Then: func(cx *core.Scope) core.Node {
				return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
					resourceSearch(cx, "skill-store-url", apptext.T("索引链接"), a.skillStoreURL.Get, a.skillStoreURL.Set, func(string) { a.loadSkillIndex() }),
					ui.Button{Text: apptext.T("加载"), TestID: "skill-store-load", Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: a.loadSkillIndex},
				}}
			}},
			core.Show{When: func() bool { return v.source.Get() == "online" }, Then: func(cx *core.Scope) core.Node {
				var chips []core.Node
				for _, topic := range []struct{ label, query string }{{"编程", "coding"}, {"设计", "design"}, {"测试", "testing"}, {"文档", "documentation"}} {
					item := topic
					chips = append(chips, ui.Button{Text: apptext.T(item.label), Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { v.query.Set(item.query); a.searchSkillsCatalog(item.query) }})
				}
				return core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6}, Children: chips}
			}},
			core.Dynamic(func(cx *core.Scope) core.Node {
				return catalogStatus(cx, a.skillStoreBusy.Get(), a.skillStoreErr.Get(), func() {
					if v.source.GetUntracked() == "custom" {
						a.loadSkillIndex()
					} else {
						a.searchOnlineSkills()
					}
				})
			}),
			core.View{Style: ui.FillRest, StyleFunc: func() core.Style { return core.Style{Height: dialogBodyHeight(a.cx, viewkit.DialogManagerBodyHeight)} }, Children: []core.Node{
				core.Dynamic(func(cx *core.Scope) core.Node { return a.skillCatalogRows(cx) }),
			}},
		}}}, Footer: []core.Node{ui.Button{Text: apptext.T("关闭"), TestID: "skill-store-close", Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: a.closeSkillStore}}}
}

func (a *app) skillCatalogRows(cx *core.Scope) core.Node {
	v := &a.resourceBrowser().skills
	list := a.skillStoreList.Get()
	installing := a.skillStoreInstalling.Get()
	var rows []core.Node
	total := 0
	for _, skill := range list {
		entry := skill
		if v.source.Get() == "custom" && !resourceMatches(v.query.Get(), entry.Name, entry.Description, entry.Author) {
			continue
		}
		total++
		if len(rows) >= v.window.Get() {
			continue
		}
		done := a.skillStoreDone[entry.ID]
		var actions []core.Node
		if done {
			actions = append(actions, resourceBadge(cx, apptext.T("已安装")))
		} else {
			actions = append(actions, ui.Button{Text: apptext.T("安装"), TestID: "skill-store-install-" + entry.ID, Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
				Busy: func() bool { return installing == entry.ID }, Disabled: func() bool { return installing != "" }, OnPress: func() { a.installSkillEntry(entry) }})
		}
		meta := entry.Author
		if entry.Installs > 0 {
			meta += "  " + apptext.T("%s 次安装", catalogMetric(entry.Installs))
		}
		home := firstNonEmpty(entry.PageURL, entry.URL)
		detail := []core.Node{resourceParagraph(cx, firstNonEmpty(entry.Description, apptext.T("打开主页，查看技能说明与包含的文件。")))}
		if safeResourceURL(home) {
			detail = append(detail, ui.Button{Text: apptext.T("技能主页"), Icon: lucide.ExternalLink, TestID: "skill-store-home-" + entry.ID, Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { a.cx.OpenURL(home, nil) }})
		}
		rows = append(rows, resourceRow(cx, "skill-store-entry-"+entry.ID, entry.Name, entry.Description, meta, lucide.Sparkles, v.selected.Get() == entry.ID,
			func() { v.selectItem(entry.ID) }, actions, detail))
	}
	if total == 0 && !a.skillStoreBusy.Get() && a.skillStoreErr.Get() == "" {
		rows = append(rows, resourceEmpty(cx, apptext.T("没有找到技能"), apptext.T("试试其他关键词，或切换资源来源。")))
	}
	if total > v.window.Get() {
		rows = append(rows, ui.Button{Text: apptext.T("加载更多"), TestID: "skill-store-more", Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { v.window.Update(func(n int) int { return n + 60 }) }})
	}
	rows = append(rows, resourceCount(cx, min(total, v.window.Get()), total))
	return a.scrollStashFor("skillStoreDialog:1").Bind(cx, core.Scroll{TestID: "skill-store-results", Style: ui.FillRest, Children: []core.Node{
		core.View{Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset, Bottom: 12}}, Children: rows},
	}})
}
