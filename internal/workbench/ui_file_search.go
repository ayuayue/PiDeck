//go:build !js && !android && !ios

package workbench

// The find-in-files dialog: a query, the matches under their files, and a
// press to open one at its line.

import (
	"fmt"
	"path/filepath"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// fileSearchDialog searches the workspace's text files for a query.
func (a *app) fileSearchDialog() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		input := core.NewHolder(cx, func(*core.Scope) core.Node {
			return core.Input{Value: a.fileSearchQuery.Get, OnChange: a.fileSearchQuery.Set,
				PlaceholderFunc: func() string { a.langRev.Get(); return apptext.T("搜索文件内容…") },
				LabelFunc:       func() string { a.langRev.Get(); return apptext.T("关键词") }, TestID: "file-search-input", AutoFocus: true,
				OnSubmit: func(string) { a.runFileSearch() },
				Style: core.Style{Height: core.Pt(32), Padding: core.Symmetric(0, 9), CornerRadius: 7, FontSize: 12,
					BorderWidth: 1},
				StyleFunc: func() core.Style {
					return core.Style{Height: core.Pt(viewkit.PanelControlSize * core.Points(max(1, cx.Env().FontScale()))),
						Color: colors.Text(), Background: colors.Field(), BorderColor: colors.FieldBorder()}
				}}
		})
		return core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			_ = a.fileSearchRev.Get()
			_ = a.fileSearchBusy.Get()
			_ = a.langRev.Get()
			root := a.quickOpenRoot()
			hits := a.fileSearchResults()
			query := a.fileSearchQuery.Get()
			busy := a.fileSearchBusy.Get()

			counts := map[string]int{}
			for _, hit := range hits {
				counts[hit.File]++
			}
			var rows []core.Node
			var keys []string
			last := ""
			for _, hit := range hits {
				hit := hit
				if hit.File != last {
					last = hit.File
					keys = append(keys, "file:"+hit.File)
					rows = append(rows, core.View{TestID: "file-search-file",
						Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6, Padding: core.Symmetric(4, 6),
							Margin: core.Edges{Top: 4}},
						Children: []core.Node{
							ui.Icon(lucide.FileText, 12, colors.Muted),
							core.Text{Content: hit.File, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
								Style:     core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontFamily: viewkit.MonoFont(), FontSize: 11},
								StyleFunc: ui.Colored(colors.Muted)},
							core.Text{Content: fmt.Sprintf("%d", counts[hit.File]), Style: core.Style{FontSize: 9.5},
								StyleFunc: ui.Colored(colors.Faint)},
						}})
				}
				keys = append(keys, fmt.Sprintf("hit:%s:%d:%d", hit.File, hit.Line, hit.Col))
				rows = append(rows, core.View{
					OnPress: func(core.PressEvent) {
						if root == "" || root != a.quickOpenRoot() {
							return
						}
						a.fileSearchOpen.Set(false)
						a.openFileAt(root, filepath.Join(root, filepath.FromSlash(hit.File)), hit.Line)
					},
					Role: core.RoleButton, Label: fmt.Sprintf("%s:%d", hit.File, hit.Line), TestID: "file-search-hit",
					StyleFunc: func() core.Style {
						return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8,
							Height:  core.Pt(viewkit.PanelActionSize * core.Points(max(1, cx.Env().FontScale()))),
							Padding: core.Symmetric(0, 6), CornerRadius: 5, Transition: viewkit.PressMotion,
							Hover: &core.Style{Background: colors.Hover()}, Active: &core.Style{Background: colors.Pressed()}}
					},
					Children: []core.Node{
						core.Text{Content: fmt.Sprintf("%d", hit.Line), Style: core.Style{Width: core.Pt(42 * core.Points(max(1, cx.Env().FontScale()))), TextAlign: core.TextAlignEnd,
							FontFamily: viewkit.MonoFont(), FontSize: 10}, StyleFunc: ui.Colored(colors.Faint)},
						core.Text{Content: hit.Text, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
							Style:     core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontFamily: viewkit.MonoFont(), FontSize: 11},
							StyleFunc: ui.Colored(colors.Text)},
					}})
			}

			summary := apptext.T("输入关键词后回车，在当前项目里搜索文件内容。")
			switch {
			case busy:
				summary = apptext.T("搜索中…")
			case query != "" && len(hits) == 0:
				summary = apptext.T("没有匹配的内容")
			case len(hits) > 0:
				summary = apptext.T("找到 %d 处，共 %d 个文件", len(hits), len(counts))
			}
			body := []core.Node{core.Text{Content: summary, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
				Style: core.Style{FontSize: 11}, StyleFunc: ui.Colored(colors.Muted), TestID: "file-search-summary"},
				core.Text{Content: apptext.T("范围：最多 %d 个索引文件，每文件前 %d 处、总计前 %d 处匹配。跳过大于 %d MB、二进制或无法读取的文件；请缩小关键词或改用文件内查找。", fileIndexMax, fileSearchPerFile, fileSearchMaxHits, fileSearchMaxBytes>>20),
					TestID: "file-search-scope", Style: core.Style{FontSize: 11, LineHeight: 16}, StyleFunc: ui.Colored(colors.Muted)}}
			if len(rows) > 0 {
				body = append(body, core.List{Count: func() int { return len(rows) }, Key: func(i int) any { return keys[i] },
					Viewport: core.ListViewportParent, Gap: 1,
					// File headings also include vertical padding and a top margin.
					EstimatedSize: viewkit.PanelRowHeight * core.Points(max(1, cx.Env().FontScale())),
					Row: func(_ *core.Scope, row core.ListRow) core.Node {
						return core.Dynamic(func(*core.Scope) core.Node { return rows[row.Index()] })
					}})
			}

			return ui.Dialog{
				Open:         a.fileSearchOpen.Get,
				OnOpenChange: func(open bool, _ base.Reason) { a.fileSearchOpen.Set(open) },
				Title:        apptext.T("在文件中搜索"),
				TestID:       "file-search",
				StyleFunc: func() core.Style {
					return core.Style{Width: a.dialogWidth(), MaxHeight: dialogHeight(cx, 620)}
				},
				Children: []core.Node{core.View{Style: core.Style{Gap: 8, FlexShrink: 1, MinHeight: core.Pt(0)}, Children: []core.Node{
					core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
						core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0)}, Children: []core.Node{input.Place()}},
						ui.Button{Text: apptext.T("搜索"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "file-search-go",
							OnPress: a.runFileSearch},
					}},
					a.scrollStashFor("fileSearchDialog:1").Bind(cx, core.Scroll{TestID: "file-search-results",
						Style: core.Style{FlexShrink: 1, MinHeight: core.Pt(0)}, Children: []core.Node{
							core.View{Style: core.Style{Gap: 6, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: body},
						}}),
				}}},
				Footer: []core.Node{
					ui.Button{Text: apptext.T("关闭"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "file-search-close",
						OnPress: func() { a.fileSearchOpen.Set(false) }},
				},
			}
		})
	})
}
