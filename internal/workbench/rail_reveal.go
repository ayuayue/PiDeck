//go:build !js && !android && !ios

package workbench

import (
	"maps"
	"strings"

	"github.com/nsgo-dev/nsgo/core"
)

// revealRailSession requests navigation once, including a row mounted by a
// later history scan. Activity keeps its own list when opening a recent run.
func (a *app) revealRailSession(s *session) {
	if a.railReveal == nil {
		return
	}
	ws := a.workspaceFor(s.Target, s.WS)
	if a.railTab.GetUntracked() != railTabActivity {
		column := railTabProjects
		if ws != nil && ws.Chat {
			column = railTabChat
		}
		a.railTab.Set(column)
	}
	query := strings.TrimSpace(a.filter.GetUntracked())
	if query != "" && !containsQuery(s.title.GetUntracked(), query) {
		a.filter.Set("")
	}
	if ws != nil {
		group := a.organization.GetUntracked().Groups[s.ID]
		prefix := ws.Target.key() + "|" + ws.Path + "|"
		collapsed := a.organizationCollapsed.GetUntracked()
		var expanded map[string]bool
		for path := group; path != ""; {
			if collapsed[prefix+path] {
				if expanded == nil {
					expanded = maps.Clone(collapsed)
				}
				delete(expanded, prefix+path)
			}
			at := strings.LastIndex(path, "/")
			if at < 0 {
				break
			}
			path = path[:at]
		}
		if expanded != nil {
			a.organizationCollapsed.Set(expanded)
		}
	}
	a.railReveal.Set(s.ID)
}

// bindRailReveal follows only an explicit navigation request. Once consumed,
// background updates to a session's row leave the reader's scroll alone.
func (a *app) bindRailReveal(s func() *session, ref *core.Ref) {
	if a.railReveal == nil {
		return
	}
	a.cx.Effect(func() {
		id := a.railReveal.Get()
		if id == "" || id != s().ID {
			return
		}
		a.cx.Post(func() {
			if a.railReveal.GetUntracked() != id || a.activeID.GetUntracked() != id {
				return
			}
			if _, ok := ref.Bounds(); !ok {
				return
			}
			ref.Reveal(core.RevealOptions{Vertical: core.ScrollAlignNearest, Animated: !a.navigationReduced(a.cx),
				Margin: core.Edges{Top: 6, Bottom: 6}})
			a.railReveal.Set("")
		})
	})
}
