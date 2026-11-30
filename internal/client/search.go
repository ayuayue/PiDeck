package client

// The phone build: it connects to a desktop PiDeck server and browses
// its projects, sessions and transcripts. The same package builds the
// desktop; Root picks this screen on iOS and Android (or with
// PIDECK_V2_MOBILE=1 for a preview on a desktop).

import (
	"fmt"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *mobileApp) resetSearch() {
	a.searchSeq++
	a.hitsQuery = ""
	a.hits.Set(nil)
	a.hitsBusy.Set(false)
	a.hitsErr.Set("")
}

func (a *mobileApp) closeSearch() {
	a.searchOpen.Set(false)
	a.resetSearch()
}

// scheduleSearch asks the desktop for message matches, once typing pauses.
func (a *mobileApp) scheduleSearch() {
	a.resetSearch()
	query := strings.TrimSpace(a.query.GetUntracked())
	client := a.client
	if len([]rune(query)) < 2 || client == nil || !a.searchOpen.GetUntracked() {
		return
	}
	seq, visit, id := a.searchSeq, a.sessionSeq, a.active.GetUntracked()
	current := func() bool {
		return seq == a.searchSeq && a.client == client && visit == a.sessionSeq &&
			a.active.GetUntracked() == id && a.searchOpen.GetUntracked() && strings.TrimSpace(a.query.GetUntracked()) == query
	}
	a.hitsBusy.Set(true)
	// A retry replaces its own error row; the debounce belongs to the app.
	a.cx.Run(func() {
		a.cx.AfterFunc(320*time.Millisecond, func() {
			if !current() {
				if seq == a.searchSeq {
					a.resetSearch()
				}
				return
			}
			go func() {
				hits, err := client.search(query, "")
				a.cx.Post(func() {
					if !current() {
						if seq == a.searchSeq {
							a.resetSearch()
						}
						return
					}
					if err != nil {
						a.hitsErr.Set(remoteErrorText(err))
					} else {
						a.hitsQuery = query
						a.hits.Set(hits)
					}
					a.hitsBusy.Set(false)
				})
			}()
		})
	})
}

// Keep the input outside the result computation: even a delayed HTTP reply
// must leave the same editor, selection and composition in place.
func (a *mobileApp) searchSheetContents(cx *core.Scope) core.Node {
	colors := ui.ColorsOf(cx)
	return core.View{Style: core.Style{Gap: 10}, Children: []core.Node{
		core.Input{
			Value: a.query.Get, OnChange: func(v string) {
				a.query.Set(v)
				a.scheduleSearch()
			}, Placeholder: apptext.T("搜索会话标题和消息"), Label: apptext.T("搜索会话"), TestID: "mobile-search-input",
			Style: core.Style{Height: core.Pt(40), Padding: core.Symmetric(0, 11), FontSize: 14, Color: colors.Text(),
				Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(), CornerRadius: 9,
				PlaceholderColor: colors.Faint(), CaretColor: colors.Text(), SelectionColor: colors.Now().Selection},
		},
		core.Dynamic(func(cx *core.Scope) core.Node {
			query := strings.ToLower(strings.TrimSpace(a.query.Get()))
			var rows []core.Node
			if query != "" {
				for _, p := range a.state.Get().Projects {
					for _, s := range p.Sessions {
						if strings.Contains(strings.ToLower(s.Title), query) {
							rows = append(rows, a.searchSessionRow(cx, p.Name, s))
						}
					}
				}
				rows = append(rows, a.hitRows(cx, query)...)
			}
			switch {
			case len(rows) > 0:
				return a.scrollStashFor("searchSheet:1").Bind(cx, core.Scroll{Style: core.Style{MaxHeight: core.Pt(420)}, Children: []core.Node{
					core.View{Style: core.Style{Gap: 1, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: rows},
				}})
			case query != "":
				return core.View{Style: core.Style{Padding: core.All(28), AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
					ui.Icon(lucide.SearchX, 26, colors.Faint),
					ui.Text(apptext.T("没有匹配的会话"), 13, ui.Medium, colors.Muted),
					ui.Text(apptext.T("换个词试试，或者新建一个会话。"), 11.5, ui.Regular, colors.Faint),
				}}
			default:
				return core.View{Style: core.Style{Padding: core.All(24), AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
					ui.Icon(lucide.Search, 24, colors.Faint),
					ui.Text(apptext.T("搜会话标题，也搜消息正文"), 12, ui.Regular, colors.Faint),
				}}
			}
		}),
	}}
}

// hitRows are the message matches under the title matches.
func (a *mobileApp) hitRows(cx *core.Scope, query string) []core.Node {
	colors := ui.ColorsOf(cx)
	hits := a.hits.Get()
	if a.hitsBusy.Get() {
		return []core.Node{core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 7, Padding: core.Symmetric(8, 16)},
			Children: []core.Node{ui.Spinner{Size: 12, Label: apptext.T("搜索消息")}, ui.Text(apptext.T("正在搜索消息…"), 11, ui.Regular, colors.Faint)}}}
	}
	if message := a.hitsErr.Get(); message != "" {
		return []core.Node{core.View{Style: core.Style{Gap: 8, Padding: core.Symmetric(8, 16)}, Children: []core.Node{
			core.Text{Content: message, Style: core.Style{FontSize: 12}, StyleFunc: ui.Colored(colors.Danger)},
			ui.Button{Text: apptext.T("重试"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "mobile-search-retry", OnPress: a.scheduleSearch},
		}}}
	}
	if len(hits) == 0 {
		if a.hitsQuery != "" {
			return []core.Node{core.View{Style: core.Style{Padding: core.Symmetric(8, 16)}, Children: []core.Node{
				ui.Text(apptext.T("没有匹配的内容"), 12, ui.Regular, colors.Faint),
			}}}
		}
		return nil
	}
	matchedQuery := a.hitsQuery
	rows := make([]core.Node, 0, len(hits))
	for _, hit := range hits {
		h := hit
		rows = append(rows, core.View{OnPress: func(core.PressEvent) {
			a.closeSearch()
			a.query.Set("")
			a.openSession(h.Session, h.Title)
			// Land on the matches rather than the top of a long history.
			a.findText.Set(strings.TrimSpace(matchedQuery))
			a.findOpen.Set(true)
		}, Role: core.RoleButton, Label: h.Title, TestID: "mobile-hit",
			StyleFunc: func() core.Style {
				return core.Style{Gap: 2, Padding: core.Symmetric(7, 12), CornerRadius: 8, Transition: viewkit.PressMotion,
					Hover: &core.Style{Background: colors.Hover()}, Active: &core.Style{Background: colors.Pressed()}}
			},
			Children: []core.Node{
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
					ui.Icon(lucide.MessageSquare, 11, colors.Faint),
					core.Text{Content: h.Title, MaxLines: 1, EllipsizeMode: core.EllipsizeTail,
						Style: core.Style{FlexGrow: 1, FontSize: 12.5}, StyleFunc: ui.Colored(colors.Text)},
					ui.Text(h.Project, 9.5, ui.Regular, colors.Faint),
				}},
				core.Text{Content: h.Snippet, MaxLines: 2, EllipsizeMode: core.EllipsizeTail,
					Style: core.Style{FontSize: 11, LineHeight: 16}, StyleFunc: ui.Colored(colors.Muted)},
			}})
	}
	return []core.Node{core.View{Style: core.Style{Gap: 1, Margin: core.Edges{Bottom: 14}}, Children: append([]core.Node{
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 7, Padding: core.Symmetric(8, 16)}, Children: []core.Node{
			ui.Icon(lucide.Search, 13, colors.Muted),
			core.Text{Content: apptext.T("消息匹配"), MaxLines: 1, Style: core.Style{FlexGrow: 1, FontSize: 12, FontWeight: ui.Semibold},
				StyleFunc: ui.Colored(colors.Text)},
			ui.Text(fmt.Sprint(len(hits)), 10, ui.Regular, colors.Faint),
		}},
	}, rows...)}}
}
