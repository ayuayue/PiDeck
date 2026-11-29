package client

import (
	"fmt"
	"slices"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

type transcriptOutlineTurn struct {
	turn   int
	prompt string
}

// Keep the server's turn numbers: loading an earlier page must not change
// an outline entry's identity, including turns with only an image.
func transcriptOutline(messages []remotewire.Message) []transcriptOutlineTurn {
	var turns []transcriptOutlineTurn
	indices := make(map[int]int)
	for _, message := range messages {
		i, exists := indices[message.Turn]
		if !exists {
			i = len(turns)
			indices[message.Turn] = i
			turns = append(turns, transcriptOutlineTurn{turn: message.Turn})
		}
		if message.Role == "user" && turns[i].prompt == "" && strings.TrimSpace(message.Text) != "" {
			turns[i].prompt = viewkit.FirstLine(message.Text, 90)
		}
	}
	return turns
}

// transcriptNavigation owns only the current transcript's navigation. Its
// observer follows the list's measured position rather than estimating a
// turn from the scroll percentage; process folding changes row heights.
func (a *mobileApp) transcriptNavigation(cx *core.Scope, rows func() []transcriptRow) (core.Node, func(core.ViewableItems)) {
	colors := ui.ColorsOf(cx)
	open := core.NewSignal(cx, false)
	current := core.NewSignal(cx, -1)
	turns := core.NewMemoFunc(cx, func() []transcriptOutlineTurn { return transcriptOutline(a.messages.Get()) }, slices.Equal)
	selected := core.NewMemo(cx, func() int {
		list := turns.Get()
		if i := slices.IndexFunc(list, func(t transcriptOutlineTurn) bool { return t.turn == current.Get() }); i >= 0 {
			return i
		}
		return len(list) - 1
	})
	lastVisible := false
	observe := func(items core.ViewableItems) {
		list := rows()
		if len(list) == 0 {
			current.Set(-1)
			lastVisible = false
			return
		}
		if items.Viewable != nil {
			lastVisible = slices.ContainsFunc(items.Viewable, func(item core.ViewToken) bool { return item.Index == len(list)-1 })
		}
		// Native scroll offsets can lag the list's size corrections. Once
		// its last row is visible, navigation has reached the latest turn.
		if lastVisible || a.atBottom.GetUntracked() {
			current.Set(list[len(list)-1].turn)
		} else if position, ok := a.scroll.ListPosition(); ok && position.Index >= 0 && position.Index < len(list) {
			current.Set(list[position.Index].turn)
		}
	}
	jump := func(turn int) {
		// Resolve at the moment of the tap: search unfolds process rows,
		// and prepending history changes every row's index.
		if i := slices.IndexFunc(rows(), func(row transcriptRow) bool { return row.turn == turn }); i >= 0 {
			a.atBottom.Set(false)
			current.Set(turn)
			a.scroll.ScrollToIndexAt(i, 0, 0, false)
		}
	}
	step := func(delta int) core.Node {
		icon, testID := lucide.ChevronDown, "mobile-turn-next"
		if delta < 0 {
			icon, testID = lucide.ChevronUp, "mobile-turn-prev"
		}
		return ui.Button{Icon: icon, Variant: ui.ButtonGhost, TestID: testID,
			LabelFunc: func() string {
				list := turns.Get()
				if len(list) == 0 {
					return apptext.T("会话大纲")
				}
				i := max(0, min(len(list)-1, selected.Get()+delta))
				return apptext.T("跳到第 %d 轮", list[i].turn+1)
			}, Disabled: func() bool { return selected.Get()+delta < 0 || selected.Get()+delta >= len(turns.Get()) },
			OnPress: func() {
				list, i := turns.GetUntracked(), selected.GetUntracked()+delta
				if i >= 0 && i < len(list) {
					jump(list[i].turn)
				}
			}}
	}
	return core.Group{
		core.View{TestID: "mobile-transcript-navigation",
			Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 4, Padding: core.Symmetric(2, 10)},
			Children: []core.Node{
				ui.Button{Text: apptext.T("会话大纲"), Icon: lucide.List, Variant: ui.ButtonGhost, TestID: "mobile-outline-toggle",
					Disabled: func() bool { return len(turns.Get()) == 0 }, OnPress: func() { open.Set(true) }},
				core.Text{TestID: "mobile-turn-position", ContentFunc: func() string {
					list, i := turns.Get(), selected.Get()
					if i < 0 {
						return "0 / 0"
					}
					return fmt.Sprintf("%d / %d", list[i].turn+1, list[len(list)-1].turn+1)
				}, Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 11, TextAlign: core.TextAlignEnd},
					StyleFunc: ui.Colored(colors.Muted)},
				step(-1), step(1),
			}},
		ui.Dialog{Open: open.Get, OnOpenChange: func(value bool, _ base.Reason) { open.Set(value) },
			Title: apptext.T("会话大纲"), Description: apptext.T("每个提问一条；点一下跳到那一轮。"),
			TestID: "mobile-outline-dialog", ContentStyle: ui.FillRest,
			StyleFunc: func() core.Style {
				return core.Style{Width: core.Pct(100), MaxWidth: core.Pt(520), Height: core.Pt(min(560, cx.Env().Window().Height*0.78))}
			}, Children: []core.Node{
				core.Show{When: func() bool { return a.transcriptErr.Get() != "" }, Then: func(cx *core.Scope) core.Node {
					return a.errorBar(cx, a.transcriptErr.Get)
				}},
				core.List{TestID: "mobile-outline-list", Style: ui.FillRest, EstimatedSize: 48,
					Count: func() int { return len(turns.Get()) }, Key: func(i int) any { return turns.Get()[i].turn },
					Header: core.Show{When: func() bool { return a.messagesBefore.Get() > 0 }, Then: func(*core.Scope) core.Node {
						return a.olderMessagesRow(colors)
					}},
					Row: func(cx *core.Scope, row core.ListRow) core.Node {
						return core.Dynamic(func(cx *core.Scope) core.Node {
							list, i := turns.Get(), row.Index()
							if i < 0 || i >= len(list) {
								return nil
							}
							t := list[i]
							prompt := t.prompt
							if prompt == "" {
								prompt = apptext.T("（没有文字）")
							}
							return core.View{TestID: "mobile-outline-row", Role: core.RoleButton,
								Label: apptext.T("跳到第 %d 轮", t.turn+1), Hint: prompt,
								OnPress: func(core.PressEvent) { open.Set(false); jump(t.turn) },
								StyleFunc: func() core.Style {
									style := core.Style{Direction: core.Row, AlignItems: core.AlignCenter, MinHeight: core.Pt(48), Gap: 10,
										Padding: core.Edges{Left: 8, Right: viewkit.PanelInset}, CornerRadius: ui.RadiusControl,
										Active: &core.Style{Background: colors.Pressed()}}
									if at := selected.Get(); at >= 0 && turns.Get()[at].turn == t.turn {
										style.Background = colors.Pressed()
									}
									return style
								}, Children: []core.Node{
									core.Text{Content: fmt.Sprint(t.turn + 1), Style: core.Style{MinWidth: core.Pt(28), FontSize: 11}, StyleFunc: ui.Colored(colors.Muted)},
									core.Text{Content: prompt, MaxLines: 2, EllipsizeMode: core.EllipsizeTail,
										Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 13}, StyleFunc: ui.Colored(colors.Text)},
								}}
						})
					}},
			}, Footer: []core.Node{ui.Button{Text: apptext.T("关闭"), Variant: ui.ButtonGhost, OnPress: func() { open.Set(false) }}},
		},
	}, observe
}
