//go:build !js && !android && !ios

package workbench

// Panel folds: whether the strips and sections around a session are open,
// such as the to-do strip and the delegation strip above the composer and
// the overview's sections in the drawer. The user's last choice is kept in
// config.json per project, and under panelAnyProject for the newest choice
// anywhere, which a project without its own choice follows; a panel nobody
// chose for keeps its default. Rows inside a transcript keep their state
// on the session instead (toolOpen, procOpen), since they name one call.

const (
	panelTodo            = "todo"
	panelDelegations     = "delegations"
	panelOverviewTodos   = "overview:todos"
	panelOverviewSession = "overview:session"
	panelOverviewUsage   = "overview:usage"

	// panelAnyProject holds the newest choice made in any project. Project
	// keys always contain "|", so it cannot name one.
	panelAnyProject = "*"
)

// sessionProjectKey is the project a session runs in, as PanelOpen keys it:
// "target|path", with a local path folded the way pathKey folds it.
func sessionProjectKey(s *session) string {
	if s == nil || s.WS == "" {
		return ""
	}
	if s.Target.remote() {
		return s.Target.key() + "|" + cleanTargetPath(s.Target, s.WS)
	}
	return s.Target.key() + "|" + pathKey(s.WS)
}

// panelOpen reports whether a panel shows open for a session: what the app
// opened for this session alone, then the user's choice in its project,
// then their newest choice anywhere, and otherwise auto. Callers in a
// reactive position read s.uiSeq, which setPanelOpen bumps.
func (a *app) panelOpen(s *session, panel string, auto bool) bool {
	if s != nil {
		if v, ok := s.openPanels[panel]; ok {
			return v
		}
	}
	if key := sessionProjectKey(s); key != "" {
		if v, ok := a.cfg.PanelOpen[key][panel]; ok {
			return v
		}
	}
	if v, ok := a.cfg.PanelOpen[panelAnyProject][panel]; ok {
		return v
	}
	return auto
}

// togglePanel flips a panel the user pressed and keeps the choice.
func (a *app) togglePanel(s *session, panel string, auto bool) {
	a.setPanelOpen(s, panel, !a.panelOpen(s, panel, auto))
}

// setPanelOpen keeps the user's choice for the session's project and as
// the newest choice anywhere, and redraws every session that reads it.
func (a *app) setPanelOpen(s *session, panel string, open bool) {
	if s != nil {
		delete(s.openPanels, panel)
	}
	keys := []string{panelAnyProject}
	if key := sessionProjectKey(s); key != "" {
		keys = append(keys, key)
	}
	write := func(c *config) {
		if c.PanelOpen == nil {
			c.PanelOpen = map[string]map[string]bool{}
		}
		for _, key := range keys {
			if c.PanelOpen[key] == nil {
				c.PanelOpen[key] = map[string]bool{}
			}
			c.PanelOpen[key][panel] = open
		}
	}
	write(&a.cfg)
	if a.st != nil {
		a.st.edit(write)
	}
	// The newest choice is every other project's fallback too, so any
	// session on screen may read it.
	a.bumpSessionUI(s)
	for _, other := range a.all {
		if other != s {
			a.bumpSessionUI(other)
		}
	}
}

// openPanelOnce opens a panel for this session alone, as the app does for
// a plan it just published; the user's next press decides again.
func (s *session) openPanelOnce(panel string) {
	if s.openPanels == nil {
		s.openPanels = map[string]bool{}
	}
	s.openPanels[panel] = true
}
