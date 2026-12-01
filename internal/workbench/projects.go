//go:build !js && !android && !ios

package workbench

// The rail's project groups: pinned projects first, then the groups the
// user named, each ordered by the chosen sort.

import (
	"slices"
	"sort"
	"strings"
	"time"
)

// projectGroup is a named run of projects.
type projectGroup struct {
	Name     string
	Named    bool
	Projects []*workspace
}

// projectGroupDirectory is a draft choice, not a workspace until saved.
type projectGroupDirectory struct {
	target target
	path   string
	label  string
}

func (d projectGroupDirectory) key() string {
	path := d.path
	if !d.target.remote() {
		path = pathKey(path)
	}
	return d.target.key() + "|" + path
}

// projectGroups returns the rail's groups in display order. The built-in
// chat is not a project: it has the rail's chat column.
func (a *app) projectGroups() []projectGroup {
	var list []*workspace
	for _, w := range a.workspaces.GetUntracked() {
		if w != nil && !w.Chat {
			list = append(list, w)
		}
	}
	a.sortProjects(list)
	var pinned, rest []*workspace
	for _, w := range list {
		if w.Pinned && strings.TrimSpace(w.Group) == "" {
			pinned = append(pinned, w)
		} else {
			rest = append(rest, w)
		}
	}
	var groups []projectGroup
	if len(pinned) > 0 {
		groups = append(groups, projectGroup{Name: "置顶", Projects: pinned})
	}
	index := map[string]int{}
	for _, w := range rest {
		group := strings.TrimSpace(w.Group)
		if i, ok := index[group]; ok {
			groups[i].Projects = append(groups[i].Projects, w)
			continue
		}
		index[group] = len(groups)
		groups = append(groups, projectGroup{Name: firstNonEmpty(group, "未分组"), Named: group != "", Projects: []*workspace{w}})
	}
	return groups
}

// sortProjects orders the list by the configured sort.
func (a *app) sortProjects(list []*workspace) {
	switch a.projectSortMode() {
	case "recent":
		sort.SliceStable(list, func(i, j int) bool {
			ti, tj := workspaceActivity(list[i]), workspaceActivity(list[j])
			if !ti.Equal(tj) {
				return ti.After(tj)
			}
			return strings.ToLower(list[i].label()) < strings.ToLower(list[j].label())
		})
	case "created":
		sort.SliceStable(list, func(i, j int) bool {
			ti, tj := list[i].Added, list[j].Added
			if ti.IsZero() != tj.IsZero() {
				return !ti.IsZero()
			}
			if !ti.Equal(tj) {
				return ti.After(tj)
			}
			return strings.ToLower(list[i].label()) < strings.ToLower(list[j].label())
		})
	case "title":
		sort.SliceStable(list, func(i, j int) bool {
			return strings.ToLower(list[i].label()) < strings.ToLower(list[j].label())
		})
	}
}

// projectSortMode is the effective order, with creation time as the default
// for configs written before a project order was chosen: a project keeps its
// place when its sessions change, so the rail does not move under the pointer.
func (a *app) projectSortMode() string {
	switch a.cfg.ProjectSort {
	case "manual", "recent", "title":
		return a.cfg.ProjectSort
	default:
		return "created"
	}
}

// workspaceActivity is the newest change among a project's sessions.
func workspaceActivity(w *workspace) time.Time {
	var latest time.Time
	for _, s := range w.Sessions.GetUntracked() {
		if t := s.updated.GetUntracked(); t.After(latest) {
			latest = t
		}
	}
	for _, s := range w.Pi.GetUntracked() {
		if t := s.updated.GetUntracked(); t.After(latest) {
			latest = t
		}
	}
	return latest
}

// saveProjects writes the rail's projects back to the config.
func (a *app) saveProjects() {
	if a.st == nil {
		return
	}
	list := a.workspaces.GetUntracked()
	a.st.edit(func(c *config) {
		out := make([]workspaceCfg, 0, len(list))
		for _, w := range list {
			out = append(out, workspaceCfg{Path: w.Path, Name: w.Name, Target: w.Target.key(),
				Expanded: w.Expanded.GetUntracked(), Group: w.Group, Pinned: w.Pinned, Added: w.Added,
				ACPPreset: w.ACPPreset, Chat: w.Chat})
		}
		c.Workspaces = out
	})
	a.projectsRev.Update(func(n int) int { return n + 1 })
	a.bumpSettings()
}

// setProjectExpanded opens or folds a project in the rail and keeps it
// that way for the next start.
func (a *app) setProjectExpanded(ws *workspace, open bool) {
	if ws == nil || ws.Expanded.GetUntracked() == open {
		return
	}
	ws.Expanded.Set(open)
	a.saveProjectFolds()
}

// saveProjectFolds writes which projects are open in the rail. Unlike
// saveProjects it only touches that one field: a fold changes nothing
// else about the projects, so nothing else needs to redraw.
func (a *app) saveProjectFolds() {
	open := map[string]bool{}
	for _, w := range a.workspaces.GetUntracked() {
		open[w.Target.key()+"|"+cleanTargetPath(w.Target, w.Path)] = w.Expanded.GetUntracked()
	}
	write := func(c *config) {
		for i := range c.Workspaces {
			w := &c.Workspaces[i]
			t := parseTarget(w.Target)
			if v, ok := open[t.key()+"|"+cleanTargetPath(t, w.Path)]; ok {
				w.Expanded = v
			}
		}
	}
	write(&a.cfg)
	if a.st != nil {
		a.st.edit(write)
	}
}

// projectGroupKey is the run a dragged project moves within: the pinned group
// or the named group it belongs to, since the rail shows those apart.
func projectGroupKey(w *workspace) string {
	if w == nil {
		return ""
	}
	group := strings.TrimSpace(w.Group)
	if w.Pinned && group == "" {
		return "\x00pinned"
	}
	return group
}

// projectDisplayOrder returns the rail's projects as the reader sees them:
// pinned first, then each named group, in the order the current sort gives.
func (a *app) projectDisplayOrder() []*workspace {
	var out []*workspace
	for _, g := range a.projectGroups() {
		out = append(out, g.Projects...)
	}
	return out
}

// materializeProjectOrder writes the displayed order into the stored list and
// leaves the chat folder where it sits. A drag starts from what the reader
// sees, so switching to manual order moves nothing but the dragged row.
func (a *app) materializeProjectOrder(list []*workspace) []*workspace {
	shown := a.projectDisplayOrder()
	var slots []int
	for i, w := range list {
		if w != nil && !w.Chat {
			slots = append(slots, i)
		}
	}
	if len(shown) != len(slots) {
		return list
	}
	out := slices.Clone(list)
	for i, slot := range slots {
		out[slot] = shown[i]
	}
	return out
}

// moveProjectOnto puts a dragged project where another row sits, inside the
// group both belong to, and switches the rail to manual order so the drop is
// what is stored as well as what is shown.
func (a *app) moveProjectOnto(source, target *workspace) bool {
	if source == nil || target == nil || source == target || source.Chat || target.Chat {
		return false
	}
	if projectGroupKey(source) != projectGroupKey(target) {
		return false
	}
	next, ok := reorderProject(a.materializeProjectOrder(a.workspaces.GetUntracked()), source, target)
	if !ok {
		return false
	}
	a.setProjectSort("manual")
	a.workspaces.Set(next)
	a.saveProjects()
	return true
}

// reorderProject returns the list with source at target's place inside their
// group. The slots other groups occupy stay where they are, so a move in one
// group never reshuffles another.
func reorderProject(list []*workspace, source, target *workspace) ([]*workspace, bool) {
	key := projectGroupKey(source)
	var slots []int
	var members []*workspace
	for i, w := range list {
		if w == nil || w.Chat || projectGroupKey(w) != key {
			continue
		}
		slots = append(slots, i)
		members = append(members, w)
	}
	from, to := -1, -1
	for i, w := range members {
		if w == source {
			from = i
		}
		if w == target {
			to = i
		}
	}
	if from < 0 || to < 0 || from == to {
		return list, false
	}
	moved := make([]*workspace, 0, len(members)-1)
	moved = append(moved, members[:from]...)
	moved = append(moved, members[from+1:]...)
	// The dragged row takes the target's index in the group: dropped on a row
	// above it moves up, on a row below it moves down.
	moved = slices.Insert(moved, to, source)
	out := slices.Clone(list)
	for i, slot := range slots {
		out[slot] = moved[i]
	}
	return out, true
}

// toggleProjectPin keeps a project at the top of the rail.
func (a *app) toggleProjectPin(w *workspace) {
	if w == nil {
		return
	}
	w.Pinned = !w.Pinned
	a.saveProjects()
}

// moveProject moves a project one place in the stored order.
func (a *app) moveProject(w *workspace, delta int) {
	if w == nil {
		return
	}
	list := a.workspaces.GetUntracked()
	idx := -1
	for i, x := range list {
		if x == w {
			idx = i
			break
		}
	}
	j := idx + delta
	if idx < 0 || j < 0 || j >= len(list) {
		return
	}
	// A move is only visible in manual order. Switch first so the stored
	// list the move changes is also the list on screen.
	a.setProjectSort("manual")
	list[idx], list[j] = list[j], list[idx]
	a.workspaces.Set(list)
	a.saveProjects()
}

// setProjectGroup puts a project in a named group, "" for ungrouped.
func (a *app) setProjectGroup(w *workspace, group string) {
	if w == nil {
		return
	}
	w.Group = strings.TrimSpace(group)
	a.saveProjects()
}

// createProjectGroup reuses each directory's workspace, keeping sessions and
// per-project state in place. A cancelled draft never calls this method.
func (a *app) createProjectGroup(name string, directories []projectGroupDirectory) {
	name = strings.TrimSpace(name)
	if name == "" {
		return
	}
	a.cx.Batch(func() {
		changed := false
		for _, dir := range directories {
			path := cleanTargetPath(dir.target, dir.path)
			if path == "" {
				continue
			}
			ws := a.workspaceFor(dir.target, path)
			if ws == nil {
				a.addWorkspaceFor(dir.target, path, "")
				ws = a.workspaceFor(dir.target, path)
			}
			if ws != nil && !ws.Chat {
				ws.Group = name
				changed = true
			}
		}
		if changed {
			a.saveProjects()
		}
	})
}

// dissolveProjectGroup restores the member projects without removing folders,
// sessions, pinning, custom names, or their original order.
func (a *app) dissolveProjectGroup(name string) {
	name = strings.TrimSpace(name)
	if name == "" {
		return
	}
	changed := false
	for _, ws := range a.workspaces.GetUntracked() {
		if ws != nil && !ws.Chat && strings.TrimSpace(ws.Group) == name {
			ws.Group = ""
			changed = true
		}
	}
	if changed {
		a.saveProjects()
	}
}

// setProjectSort changes how the rail orders projects.
func (a *app) setProjectSort(sort string) {
	a.cfg.ProjectSort = sort
	if a.st != nil {
		a.st.change(func(c *config) { c.ProjectSort = sort })
		a.saveConfigAsync()
	}
	a.projectsRev.Update(func(n int) int { return n + 1 })
	a.bumpSettings()
}

// askProjectGroup opens the group dialog for a project.
func (a *app) askProjectGroup(w *workspace) {
	if w == nil {
		return
	}
	a.projectGroupPath.Set(w.Path)
	a.projectGroupText.Set(w.Group)
	a.projectGroupOpen.Set(true)
}

// saveProjectGroup applies the dialog's group.
func (a *app) saveProjectGroup() {
	path := a.projectGroupPath.GetUntracked()
	for _, w := range a.workspaces.GetUntracked() {
		if w.Path == path {
			a.setProjectGroup(w, a.projectGroupText.GetUntracked())
			break
		}
	}
	a.projectGroupOpen.Set(false)
}

// pinProjectLabel names the pin action for a project's state.
func pinProjectLabel(w *workspace) string {
	if w != nil && w.Pinned {
		return "取消置顶"
	}
	return "置顶项目"
}

// projectGroupNames lists the groups already in use.
func (a *app) projectGroupNames() []string {
	seen := map[string]bool{}
	var out []string
	for _, w := range a.workspaces.GetUntracked() {
		g := strings.TrimSpace(w.Group)
		if g == "" || seen[g] {
			continue
		}
		seen[g] = true
		out = append(out, g)
	}
	sort.Strings(out)
	return out
}
