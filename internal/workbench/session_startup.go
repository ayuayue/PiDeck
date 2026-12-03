//go:build !js && !android && !ios

package workbench

import (
	"path/filepath"
	"slices"
)

// loadStartupSessions reads the app's own history before draft-only sessions
// and external histories can claim the same IDs. Publication merges into the
// current projects, preserving anything the user opened while it was read.
func (a *app) loadStartupSessions() {
	st, cx := a.st, a.cx
	savedTabs := slices.Clone(a.cfg.Tabs)
	initialTabs := slices.Clone(a.tabs.GetUntracked())
	initialID, initialWS := a.activeID.GetUntracked(), a.activeWS.GetUntracked()
	initialPane, pendingActive := a.activePane.GetUntracked(), a.pendingActive
	a.startupLoading.Set(true)
	go func() {
		// Apply the current custom titles on publication, including removals.
		metas := st.scanSessions(nil)
		archives := readACPArchives(filepath.Join(st.dir, "acp-sessions"))
		drafts := readSessionDrafts(st.dir)
		if cx.Context().Err() != nil {
			return
		}
		cx.Post(func() {
			defer a.startupLoading.Set(false)
			if a.st != st {
				return
			}
			if len(metas) > 0 || len(archives) > 0 {
				a.warmOK = true
			}
			a.draftsAtStart = drafts
			byKey := map[string][]sessionMeta{}
			for _, m := range metas {
				key := parseTarget(m.Target).key() + "|" + pathKey(m.Cwd)
				byKey[key] = append(byKey[key], m)
			}
			for _, ws := range a.workspaces.GetUntracked() {
				list := slices.Clone(ws.Sessions.GetUntracked())
				seen := make(map[string]bool, len(list))
				for _, s := range list {
					seen[s.ID] = true
				}
				for _, m := range byKey[ws.Target.key()+"|"+pathKey(ws.Path)] {
					if existing := a.byID[m.ID]; existing != nil && (existing.deleting || existing.Target != ws.Target || pathKey(existing.WS) != pathKey(ws.Path)) {
						continue
					}
					if seen[m.ID] {
						continue
					}
					if title := a.cfg.Titles[m.ID]; title != "" {
						m.Title = title
					}
					list = append(list, a.makeSession(m, ws.Target))
					seen[m.ID] = true
				}
				if !sameSessions(ws.Sessions.GetUntracked(), list) {
					ws.Sessions.Set(list)
				}
			}
			for _, arch := range archives {
				a.restoreACPArchive(arch)
			}
			a.restoreDraftSessions()

			tabs := slices.Clone(a.tabs.GetUntracked())
			untouched := slices.Equal(tabs, initialTabs)
			restoreActive := untouched && a.activeID.GetUntracked() == initialID && a.activeWS.GetUntracked() == initialWS &&
				a.activePane.GetUntracked() == initialPane && a.pendingActive == pendingActive
			for _, id := range a.pendingTabs {
				if s := a.byID[id]; s != nil && !s.deleting && !slices.Contains(tabs, id) {
					tabs = append(tabs, id)
				}
			}
			if untouched {
				var ordered []string
				for _, id := range savedTabs {
					if slices.Contains(tabs, id) && !slices.Contains(ordered, id) {
						ordered = append(ordered, id)
					}
				}
				for _, id := range tabs {
					if !slices.Contains(ordered, id) {
						ordered = append(ordered, id)
					}
				}
				tabs = ordered
			}
			if len(tabs) == 0 && restoreActive {
				if s := a.byID[a.cfg.LastSession]; s != nil && !s.deleting {
					tabs = []string{s.ID}
				}
			}
			if !slices.Equal(a.tabs.GetUntracked(), tabs) {
				a.tabs.Set(tabs)
			}
			a.pendingTabs = slices.DeleteFunc(a.pendingTabs, func(id string) bool { return a.byID[id] != nil })
			if restoreActive {
				active := pendingActive
				if !slices.Contains(tabs, active) {
					active = ""
				}
				if active == "" && initialID == "" && len(tabs) > 0 {
					active = tabs[0]
				}
				if s := a.byID[active]; s != nil {
					a.pendingActive = ""
					a.activeID.Set(s.ID)
					if ws := a.workspaceFor(s.Target, s.WS); ws != nil {
						a.activeWS.Set(projectWireKey(ws))
					}
					a.openSessionHistory(s)
					a.revealTab(s.ID)
				}
			} else {
				a.pendingActive = ""
			}
			for _, ws := range a.workspaces.GetUntracked() {
				if len(a.pendingTabs) > 0 && ws.Target.remote() {
					a.scanProject(ws)
				}
			}
			a.reloadFrameworks()
			a.startTaskScheduler()
		})
	}()
}

func (a *app) projectHistoryLoading(ws *workspace) bool {
	return ws != nil && ((a.startupLoading != nil && a.startupLoading.Get()) || ws.PiLoading.Get() ||
		(ws.NativeLoading != nil && ws.NativeLoading.Get()))
}
