//go:build !js && !android && !ios

package workbench

import (
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) openFavorites() { a.openPane(paneFavorites) }

func filterFavorites(list []favoriteEntry, kind, query string) []favoriteEntry {
	query = strings.ToLower(strings.TrimSpace(query))
	var out []favoriteEntry
	for _, e := range list {
		if kind != "" && e.Kind != kind {
			continue
		}
		if query != "" && !strings.Contains(strings.ToLower(e.SessionTitle+"\n"+e.Project+"\n"+e.Prompt+"\n"+e.Text), query) {
			continue
		}
		out = append(out, e)
	}
	return out
}

func (a *app) favoritesPane() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		selected, wide := core.NewSignal(cx, ""), core.NewSignal(cx, true)
		reading := core.NewSignal(cx, favoriteEntry{})
		readerOpen := core.NewSignal(cx, false)
		viewFavorite := func(e favoriteEntry) {
			selected.Set(e.ID)
			reading.Set(e)
			readerOpen.Set(true)
		}
		count := func(kind string) func() int {
			return func() int {
				a.favRev.Get()
				n := 0
				for _, e := range a.favoriteList() {
					if kind == "" || e.Kind == kind {
						n++
					}
				}
				return n
			}
		}
		var filters []core.Node
		for _, f := range []struct{ id, label string }{{"", "全部"}, {favoriteReply, "消息"}, {favoriteSession, "会话"}} {
			filters = append(filters, a.managementFilter(cx, "favorite-filter-"+f.id, f.label, count(f.id),
				func() bool { return a.favKind.Get() == f.id }, func() { a.favKind.Set(f.id) }))
		}
		body := core.Dynamic(func(cx *core.Scope) core.Node {
			a.favRev.Get()
			a.langRev.Get()
			all := a.favoriteList()
			shown := filterFavorites(all, a.favKind.Get(), a.favQuery.Get())
			if len(shown) == 0 {
				text := apptext.T("没有匹配的收藏。")
				if len(all) == 0 {
					text = apptext.T("还没有收藏。收藏一条消息或一个会话，它们会留在这里。")
				}
				return managementPanel(cx, "favorite-empty", ui.FillRest, resourceEmpty(cx, apptext.T("收藏夹"), text))
			}
			current := func() favoriteEntry {
				for _, e := range shown {
					if e.ID == selected.Get() {
						return e
					}
				}
				return shown[0]
			}
			list := core.List{TestID: "favorite-list", Count: func() int { return len(shown) }, Key: func(i int) any { return shown[i].ID },
				Style: ui.FillRest, Gap: 8, EstimatedSize: 132, Row: func(cx *core.Scope, row core.ListRow) core.Node {
					return core.Each(func() []favoriteEntry {
						i := row.Index()
						if i >= len(shown) {
							return nil
						}
						return shown[i : i+1]
					}, func(e favoriteEntry) string { return e.ID }, func(cx *core.Scope, get func() favoriteEntry, _ func() int) core.Node {
						e := get()
						return core.View{Style: core.Style{Padding: core.Edges{Left: 12, Right: viewkit.PanelInset}}, Children: []core.Node{
							a.favoriteManagementCard(cx, e, func() bool { return current().ID == e.ID }, func() { selected.Set(e.ID) }, func() { viewFavorite(e) }),
						}}
					})
				}}
			return core.View{TestID: "favorite-management-layout", Style: ui.FillRest.Merge(core.Style{FlexBasis: core.Pct(0), Gap: viewkit.PanelGap}),
				StyleFunc: func() core.Style {
					if wide.Get() {
						return core.Style{Direction: core.Row}
					}
					return core.Style{Direction: core.Column}
				}, Children: []core.Node{
					core.View{TestID: "favorite-catalog", StyleFunc: func() core.Style {
						st := core.Style{MinWidth: core.Pt(0), MinHeight: core.Pt(0), FlexShrink: 1}
						if wide.Get() {
							st.Width = core.Pct(42)
						} else {
							st.Height = core.Pct(42)
						}
						return st
					}, Children: []core.Node{
						managementPanel(cx, "favorite-catalog-panel", ui.FillRest.Merge(core.Style{Padding: core.Edges{Top: 12, Bottom: 12}}), list),
					}},
					managementPanel(cx, "favorite-inspector", ui.FillRest, core.Dynamic(func(cx *core.Scope) core.Node {
						e := current()
						return a.favoriteManagementDetail(cx, e, func() { viewFavorite(e) })
					})),
				}}
		})
		return core.View{Style: ui.FillRest.Merge(core.Style{FlexBasis: core.Pct(0)}), Children: []core.Node{
			a.managementHeader(cx, "收藏夹", "消息保存的是当时的正文快照；会话保存的是引用，点开会回到原对话。", lucide.Star,
				ui.Button{TextFunc: func() string { a.langRev.Get(); return apptext.T("清空收藏") }, Icon: lucide.Trash, Variant: ui.ButtonGhost,
					TestID: "favorite-clear", Disabled: func() bool { return count("")() == 0 }, OnPress: func() {
						a.askConfirm("清空收藏", "所有收藏都会删除，原会话不受影响。", "清空", a.clearFavorites)
					}}),
			core.View{Style: ui.FillRest.Merge(core.Style{FlexBasis: core.Pct(0), Gap: 12, Padding: core.All(viewkit.PanelInset)}),
				OnLayout: func(b core.Bounds) { wide.Set(b.Size.Width >= 720) }, Children: []core.Node{
					core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Wrap: core.Wrap, Gap: 12}, Children: []core.Node{
						core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 4}, Children: filters},
						core.View{Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(180)}, Children: []core.Node{
							a.managementSearch(cx, "favorite-search", "搜索收藏…", a.favQuery.Get, a.favQuery.Set),
						}},
					}},
					body,
				}},
			a.favoriteReadDialog(reading.Get, readerOpen),
		}}
	})
}

func (a *app) favoriteManagementCard(cx *core.Scope, e favoriteEntry, selected func() bool, selectItem, view func()) core.Node {
	colors := ui.ColorsOf(cx)
	icon := lucide.Quote
	if e.Kind == favoriteSession {
		icon = lucide.MessageCircle
	}
	title := viewkit.FirstLine(e.SessionTitle, 100)
	if title == "" {
		title = favoriteKindLabel(e.Kind)
	}
	return core.View{TestID: favoriteKeyDown(e), StyleFunc: func() core.Style {
		st := core.Style{MinWidth: core.Pt(0), Padding: core.All(10), Gap: 8, CornerRadius: 7, BorderWidth: 1, BorderColor: colors.Line()}
		if selected() {
			st.Background, st.BorderColor = ui.Alpha(colors.Accent(), 0.07), ui.Alpha(colors.Accent(), 0.35)
		}
		return st
	}, Children: []core.Node{core.View{TestID: "favorite-card", Style: core.Style{MinWidth: core.Pt(0), Gap: 8}, Children: []core.Node{
		ui.Press{TestID: "favorite-select-" + e.ID, Label: title, OnPress: selectItem,
			Style: core.Style{Gap: 6, MinWidth: core.Pt(0)}, StyleFunc: func() core.Style { return core.Style{FocusVisible: ui.FocusRing(cx, -2), CornerRadius: 4} },
			Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, MinWidth: core.Pt(0)}, Children: []core.Node{
					ui.Icon(icon, viewkit.PanelDetailIconSize, colors.Accent),
					core.Text{Content: title, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
						Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0), FontSize: viewkit.PanelTextSize, FontWeight: ui.Semibold}, StyleFunc: ui.Colored(colors.Text)},
				}},
				core.Text{Content: favoriteSummary(e, 180), MaxLines: 2, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FontSize: viewkit.PanelCaptionSize, LineHeight: 18}, StyleFunc: ui.Colored(colors.Muted)},
			}},
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 4, MinWidth: core.Pt(0)}, Children: []core.Node{
			managementTag(cx, favoriteKindLabel(e.Kind), colors.Accent),
			core.View{Style: core.Style{FlexGrow: 1}},
			core.Show{When: func() bool { return e.Kind == favoriteReply }, Then: func(*core.Scope) core.Node {
				return ui.IconButton{Icon: lucide.BookOpen, Label: apptext.T("查看详情"), TestID: "favorite-view-" + e.ID, Tint: colors.Accent,
					Size: viewkit.PanelControlSize, IconSize: viewkit.PanelDetailIconSize, OnPress: view}
			}},
			ui.IconButton{Icon: lucide.Copy, Label: apptext.T("复制收藏"), TestID: "favorite-copy-" + e.ID, Tint: colors.Accent,
				Size: viewkit.PanelControlSize, IconSize: viewkit.PanelDetailIconSize, OnPress: func() { a.copyFavorite(e) }},
			ui.IconButton{Icon: lucide.ArrowUpRight, Label: apptext.T("打开原会话"), TestID: "favorite-open-" + e.ID, Tint: colors.Accent,
				Size: viewkit.PanelControlSize, IconSize: viewkit.PanelDetailIconSize, Disabled: func() bool { return e.SessionID == "" }, OnPress: func() { a.openFavorite(e) }},
			ui.IconButton{Icon: lucide.Trash, Label: apptext.T("移除收藏"), TestID: "favorite-delete-" + e.ID, Tint: colors.Danger,
				Size: viewkit.PanelControlSize, IconSize: viewkit.PanelDetailIconSize, OnPress: func() { a.removeFavorite(e.ID) }},
		}},
	}}}}
}

func (a *app) copyFavorite(e favoriteEntry) {
	text := e.Text
	if e.Kind == favoriteSession {
		text = e.SessionTitle
		if text == "" {
			text = e.SessionID
		}
	}
	if strings.TrimSpace(text) == "" {
		a.toast(ui.ToastInfo, "这条收藏没有正文", "")
		return
	}
	a.copyText(text, apptext.T("收藏内容"))
}
