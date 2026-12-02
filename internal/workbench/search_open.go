//go:build !js && !android && !ios

package workbench

import (
	"context"
	"strings"

	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) chooseSearchHit(result *searchResult, hit searchHit) {
	if a.searchResults.GetUntracked() != result || result.query != strings.TrimSpace(a.searchText.GetUntracked()) ||
		!hit.inScope(a.searchScope.GetUntracked()) {
		return
	}
	a.rememberSearch(a.searchText.GetUntracked())
	a.closeSearch()
	if s := a.byID[hit.ID]; s != nil {
		a.selectSession(s)
		return
	}
	if strings.HasSuffix(strings.ToLower(hit.File), ".json") {
		a.openSearchArchive(hit)
		return
	}
	a.openSearchSession(hit)
}

func (a *app) openSearchArchive(hit searchHit) {
	cx, st := a.cx, a.st
	lifetime := a.lifetime
	if lifetime == nil {
		lifetime = cx.Context()
	}
	ctx, cancel := context.WithCancel(lifetime)
	a.searchCancel = cancel
	active, project, pane := a.activeID.GetUntracked(), a.activeWS.GetUntracked(), a.activePane.GetUntracked()
	workspace := a.workspaceOf(hit.Cwd)
	go func() {
		arch, ok := readACPArchiveFile(hit.File)
		if ctx.Err() != nil {
			return
		}
		cx.Post(func() {
			if ctx.Err() != nil {
				return
			}
			cancel()
			a.searchCancel = nil
			if a.st != st || a.activeID.GetUntracked() != active || a.activeWS.GetUntracked() != project ||
				a.activePane.GetUntracked() != pane || (workspace != nil && a.workspaceOf(hit.Cwd) != workspace) {
				return
			}
			if s := a.byID[hit.ID]; s != nil {
				a.selectSession(s)
				return
			}
			if ok {
				if arch.ID != hit.ID || pathKey(arch.Cwd) != pathKey(hit.Cwd) {
					return
				}
				if a.workspaceOf(arch.Cwd) == nil {
					a.addWorkspace(arch.Cwd)
				}
				if s := a.restoreACPArchive(arch); s != nil {
					a.selectSession(s)
					return
				}
			}
			a.openSearchSession(hit)
		})
	}()
}

func (a *app) openSearchSession(hit searchHit) {
	ws := a.workspaceOf(hit.Cwd)
	if ws == nil {
		a.addWorkspace(hit.Cwd)
		ws = a.workspaceOf(hit.Cwd)
	}
	if ws == nil {
		a.toast(ui.ToastError, "打不开这个会话", "它的项目目录不在本机。")
		return
	}
	meta := sessionMeta{ID: hit.ID, Cwd: hit.Cwd, File: hit.File, Title: hit.Title,
		Updated: hit.Updated, External: hit.External}
	s := a.makeSession(meta, localTarget)
	ws.Sessions.Update(func(ss []*session) []*session { return append([]*session{s}, ss...) })
	a.selectSession(s)
}
