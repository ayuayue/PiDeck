//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"math"
	"path/filepath"
	"slices"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

const (
	changeChipHeight    core.Points = 24
	changeChipPadding   core.Points = 6
	changeChipBorder    core.Points = 1
	changeChipGap       core.Points = 4
	changeChipRowHeight             = changeChipHeight + 2*changeChipBorder
	changeChipMinWidth              = changeChipHeight + 2*(changeChipPadding+changeChipBorder)
	changeChipMaxWidth  core.Points = 240
	changeListMaxHeight core.Points = 200
)

type changeChip struct {
	fileChange
	name  string
	index int
	width core.Points
}

// changeSummary keeps a single preview row and mounts extra rows on demand.
func (a *app) changeSummary(s *session, t func() turn) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		changes := core.NewMemoFunc(cx, func() []fileChange { return turnChanges(t()) }, slices.Equal)
		return core.Show{When: func() bool { return len(changes.Get()) > 0 }, Then: func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			key := s.ID + "/changes/" + t().ID
			open := core.NewMemo(cx, func() bool {
				s.uiSeq.Get()
				return s.toolOpen(key, false)
			})
			width := core.NewSignal(cx, core.Points(0))
			fontSize := func() core.Points { return a.readingDetailFont() - 1 }
			measure := func(name string, family string, weight core.FontWeight) core.Points {
				font := core.Font{Family: family, Size: fontSize(), Weight: weight, Language: cx.Env().Locale()}
				return core.Points(math.Ceil(float64(cx.MeasureText(name, font).Width)))
			}
			chip := func(change fileChange, index int) changeChip {
				name := filepath.Base(filepath.FromSlash(change.Path))
				w := measure(name, cx.Theme().Mono, ui.Regular) + changeChipMinWidth
				return changeChip{fileChange: change, name: name, index: index, width: min(w, changeChipMaxWidth)}
			}
			toggleWidth := core.NewMemo(cx, func() core.Points {
				family := cx.Theme().Sans
				return max(measure(apptext.T("更多"), family, ui.Medium), measure(apptext.T("收起"), family, ui.Medium)) + 2*changeChipPadding
			})
			preview := core.NewMemoFunc(cx, func() []changeChip {
				available := width.Get()
				if available <= 0 {
					return nil
				}
				var shown []changeChip
				remaining := available
				for i, change := range changes.Get() {
					card := chip(change, i)
					if i > 0 && card.width > remaining {
						available -= toggleWidth.Get() + changeChipGap
						if available < changeChipMinWidth {
							return nil
						}
						return shown[:changeChipsFit(shown, available)]
					}
					shown = append(shown, card)
					remaining -= card.width + changeChipGap
				}
				return shown
			}, slices.Equal)
			more := func() bool { return width.Get() > 0 && len(preview.Get()) < len(changes.Get()) }
			previewWidth := func() core.Points {
				available := width.Get()
				if more() {
					available -= toggleWidth.Get() + changeChipGap
				}
				return max(0, available)
			}
			caption := func() string {
				if open.Get() {
					return apptext.T("收起")
				}
				return apptext.T("更多")
			}
			cards := func(items func() []changeChip, available func() core.Points) core.Node {
				return core.Each(items, func(c changeChip) string { return c.Path }, func(cx *core.Scope, item func() changeChip, _ func() int) core.Node {
					return core.Dynamic(func(cx *core.Scope) core.Node { return a.changeCard(cx, s, item(), available) })
				})
			}
			toggle := core.Show{When: more, Then: func(cx *core.Scope) core.Node {
				return base.Button{TestID: "turn-changes-more", LabelFunc: caption, Expanded: open.Get,
					HintFunc: func() string {
						if open.Get() {
							return ""
						}
						return apptext.T("另有 %d 项", len(changes.Get())-len(preview.Get()))
					},
					OnPress: func(core.PressEvent) { s.toggleOpen(key) },
					Style: core.Style{Height: core.Pt(changeChipRowHeight), MinWidth: core.Pt(0), AlignItems: core.AlignCenter,
						JustifyContent: core.JustifyCenter, Padding: core.Symmetric(0, changeChipPadding), CornerRadius: ui.RadiusControl},
					StyleFunc: func() core.Style {
						return core.Style{Width: core.Pt(min(width.Get(), toggleWidth.Get())),
							Hover: &core.Style{Background: colors.Hover()}, FocusVisible: ui.FocusRing(cx, 2)}
					},
					Children: []core.Node{core.Text{ContentFunc: caption, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
						Style: core.Style{MinWidth: core.Pt(0), FontWeight: ui.Medium}, StyleFunc: func() core.Style {
							return core.Style{FontFamily: cx.Theme().Sans, FontSize: fontSize(), Color: colors.Muted()}
						}}},
				}
			}}
			rowStyle := core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: changeChipGap, MinWidth: core.Pt(0)}
			expanded := core.Show{When: func() bool { return more() && open.Get() }, Then: func(cx *core.Scope) core.Node {
				measured := core.NewMemoFunc(cx, func() []changeChip {
					files := changes.Get()
					all := make([]changeChip, len(files))
					for i, file := range files {
						all[i] = chip(file, i)
					}
					return all
				}, slices.Equal)
				available := func() core.Points { return max(0, width.Get()-viewkit.PanelInset) }
				rows := core.NewMemoFunc(cx, func() [][]changeChip {
					var lines [][]changeChip
					w := available()
					for rest := measured.Get()[len(preview.Get()):]; len(rest) > 0; {
						n := changeChipsFit(rest, w)
						lines = append(lines, rest[:n])
						rest = rest[n:]
					}
					return lines
				}, nil)
				style := rowStyle
				style.Padding.Right = viewkit.PanelInset
				return core.List{TestID: "turn-change-list", EstimatedSize: changeChipRowHeight, Gap: changeChipGap,
					Count: func() int { return len(rows.Get()) }, Key: func(i int) any { return rows.Get()[i][0].Path },
					Style: core.Style{Width: core.Pct(100), MinWidth: core.Pt(0)}, StyleFunc: func() core.Style {
						height := core.Points(len(rows.Get()))*(changeChipRowHeight+changeChipGap) - changeChipGap
						return core.Style{Height: core.Pt(min(changeListMaxHeight, max(0, height)))}
					}, Row: func(_ *core.Scope, row core.ListRow) core.Node {
						return core.View{Style: style, Children: []core.Node{cards(func() []changeChip {
							list, index := rows.Get(), row.Index()
							if index >= len(list) {
								return nil
							}
							return list[index]
						}, available)}}
					}}
			}}
			return core.View{TestID: "turn-change-summary", OnLayout: func(b core.Bounds) { width.Set(b.Size.Width) },
				Style: core.Style{Width: core.Pct(100), MinWidth: core.Pt(0), Gap: changeChipGap}, Children: []core.Node{
					core.View{Style: rowStyle, Children: []core.Node{cards(preview.Get, previewWidth), toggle}},
					expanded,
				}}
		}}
	})
}

// A filename wider than its whole row takes the row and truncates in its chip.
func changeChipsFit(chips []changeChip, width core.Points) int {
	for i, chip := range chips {
		if i > 0 && chip.width > width {
			return i
		}
		width -= chip.width + changeChipGap
	}
	return len(chips)
}

func (a *app) changeCard(cx *core.Scope, s *session, chip changeChip, available func() core.Points) core.Node {
	colors := ui.ColorsOf(cx)
	change, index := chip.fileChange, chip.index
	hint := change.Path
	if change.Added > 0 || change.Removed > 0 {
		hint += fmt.Sprintf("\n+%d −%d", change.Added, change.Removed)
	}
	return core.View{TestID: "turn-change-card", Label: change.Path,
		Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Height: core.Pt(changeChipRowHeight), FlexShrink: 1,
			MinWidth: core.Pt(0), CornerRadius: ui.RadiusControl, BorderWidth: changeChipBorder, Overflow: core.Hidden},
		StyleFunc: func() core.Style {
			return core.Style{Width: core.Pt(min(chip.width, available())), BorderColor: colors.Border(), Background: colors.Surface()}
		}, Children: []core.Node{
			ui.Press{Label: apptext.T("查看差异") + " · " + change.Path, TestID: fmt.Sprintf("turn-change-%d", index),
				OnPress: func() { a.openChangedFile(s, change) }, Tooltip: hintCard(cx, func() string { return hint }),
				Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0),
					MinHeight: core.Pt(changeChipHeight), Padding: core.Symmetric(1, changeChipPadding)},
				StyleFunc: func() core.Style {
					return core.Style{Hover: &core.Style{Background: colors.Hover()}, FocusVisible: ui.FocusRing(cx, 2)}
				},
				Children: []core.Node{core.Text{Content: chip.name, MaxLines: 1, EllipsizeMode: core.EllipsizeMiddle,
					Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0), FontWeight: ui.Regular}, StyleFunc: func() core.Style {
						return core.Style{FontFamily: cx.Theme().Mono, FontSize: a.readingDetailFont() - 1, Color: colors.Text()}
					}}}},
			ui.IconButton{Icon: lucide.SquarePen, Label: apptext.T("编辑") + " · " + change.Path, TestID: fmt.Sprintf("turn-change-edit-%d", index),
				Size: changeChipHeight, IconSize: 11, Tint: colors.Accent, OnPress: func() { a.editChangedFile(s, change.Path) }},
		}}
}
