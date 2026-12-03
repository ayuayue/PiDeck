//go:build !js && !android && !ios

package workbench

// Looks and add-ons. A theme is a set of palette roles and design tokens
// over the app's own; a plugin is a folder of JSON that adds commands and
// themes. Neither runs code, so a broken add-on can only be dull, not
// dangerous, and both are read again without restarting.
//
// A plugin's manifest is its contract:
//
//	{
//	  "id": "team", "name": "团队提示词", "version": "1.0.0",
//	  "contributes": {
//	    "commands": [{"id": "review", "title": "梳理改动", "icon": "git",
//	      "action": {"type": "prompt", "prompt": "看看未提交的改动。"}}],
//	    "themes": ["themes/team-blue.json"]
//	  }
//	}
//
// Top-level "prompts" and "themes" are the older shape and still load.

// scanProject reads the shared store and optional external history for one
// project when it is opened or manually refreshed.
func (a *app) scanProject(ws *workspace) {
	if ws == nil || a.st == nil {
		return
	}
	if !ws.Target.remote() {
		a.scanProjectAgentHistory(ws)
	}
	if ws.piLoaded || ws.PiLoading.GetUntracked() {
		return
	}
	if ws.Target.remote() {
		a.scanTargetSessions(ws)
		return
	}
	ws.PiLoading.Set(true)
	cwd := pathKey(ws.Path)
	st, scanPi := a.st, a.cfg.ScanPi
	projects := []string{ws.Path}
	go func() {
		metas := st.scanProjectSessions(projects, scanPi, func(c string) bool { return pathKey(c) == cwd })
		a.cx.Post(func() {
			if a.st != st || a.workspaceFor(ws.Target, ws.Path) != ws {
				return
			}
			a.setProjectPiSessions(ws, metas)
		})
	}()
}

// rescanPi reads pi's own sessions for the projects on screen. It runs
// again when a project is added, so a new folder shows its history at once.
func (a *app) rescanPi() {
	if a.st == nil {
		return
	}
	// Projects not read yet pulse while the scan runs, so a count that is
	// still unknown does not read as zero.
	for _, ws := range a.workspaces.GetUntracked() {
		if !ws.Target.remote() && !ws.piLoaded {
			ws.PiLoading.Set(true)
		}
	}
	allowed := map[string]bool{}
	for _, ws := range a.workspaces.GetUntracked() {
		if !ws.Target.remote() {
			allowed[pathKey(ws.Path)] = true
		}
	}
	scanAll := a.cfg.ScanAll
	keep := func(cwd string) bool {
		if scanAll {
			return true
		}
		return allowed[pathKey(cwd)]
	}
	st, scanPi := a.st, a.cfg.ScanPi
	projects := a.localProjectPaths()
	// One pass at a time: the newest one answers, so a pass started before
	// a project was added cannot put the old lists back.
	a.piScanGen++
	gen := a.piScanGen
	go func() {
		metas := st.scanProjectSessions(projects, scanPi, keep)
		byCwd := map[string][]sessionMeta{}
		for _, m := range metas {
			cwd := pathKey(m.Cwd)
			byCwd[cwd] = append(byCwd[cwd], m)
		}
		a.cx.Post(func() {
			if a.st != st || gen != a.piScanGen {
				return // a newer pass already answered
			}
			a.setPiSessions(byCwd)
		})
	}()
}

// setPiSessions publishes shared and external history without replacing live
// sessions, drafts, or unchanged lists.
func (a *app) setPiSessions(byCwd map[string][]sessionMeta) {
	for _, ws := range a.workspaces.GetUntracked() {
		if !ws.Target.remote() {
			a.setProjectPiSessions(ws, byCwd[pathKey(ws.Path)])
		}
	}
}

func (a *app) setProjectPiSessions(ws *workspace, metas []sessionMeta) {
	owned := append([]*session(nil), ws.Sessions.GetUntracked()...)
	seen := make(map[string]bool, len(owned))
	for _, s := range owned {
		seen[s.ID] = true
	}
	var external []*session
	for _, m := range metas {
		if m.External && !a.cfg.ScanPi {
			continue
		}
		if existing := a.byID[m.ID]; existing != nil && (existing.deleting || existing.Target != ws.Target || pathKey(existing.WS) != pathKey(ws.Path)) {
			continue
		}
		if title := a.cfg.Titles[m.ID]; title != "" {
			m.Title = title
		}
		s := a.makeSession(m, ws.Target)
		if s.External {
			external = append(external, s)
		} else if !seen[s.ID] {
			owned = append(owned, s)
			seen[s.ID] = true
		}
	}
	ownedChanged := !sameSessions(ws.Sessions.GetUntracked(), owned)
	externalChanged := !sameSessions(ws.Pi.GetUntracked(), external)
	if ownedChanged || externalChanged {
		a.animateNextLayout()
	}
	if ownedChanged {
		ws.Sessions.Set(owned)
	}
	if externalChanged {
		ws.Pi.Set(external)
	}
	ws.piLoaded = true
	ws.PiLoading.Set(false)
}

// sameSessions reports whether two readings of a project's pi sessions are
// the same list in the same order. The session objects of an unchanged
// project are reused, so the pointers tell it.
func sameSessions(a, b []*session) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// reopenSavedTabs puts the tabs a saved config names back on screen; pi's
// own sessions among them are read after the window is up.
func (a *app) reopenSavedTabs() {
	for _, id := range a.cfg.Tabs {
		if a.byID[id] == nil {
			continue
		}
		a.addTab(id)
		if id == a.pendingActive && a.activeID.GetUntracked() == "" {
			a.pendingActive = ""
			a.activeID.Set(id)
		}
		if s := a.byID[id]; s != nil {
			a.scanProject(a.workspaceFor(s.Target, s.WS))
		}
	}
}

// piPath is the pi binary the probe found, "pi" until it runs.
func (a *app) piPath() string {
	if a.cfg.PiExecutable != "" {
		return a.cfg.PiExecutable
	}
	if p := a.env.GetUntracked().PiPath; p != "" {
		return p
	}
	return "pi"
}

// piReady reports whether pi answered on this machine.
func (a *app) piReady() bool {
	info := a.env.GetUntracked()
	return info.PiPath != "" && info.PiError == ""
}
