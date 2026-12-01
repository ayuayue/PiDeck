//go:build !js && !android && !ios

package workbench

// The tab bar's display order. Pinned tabs come first, in their own order;
// the rest gather into one run per project, each run in the order its first
// tab was opened. A tab whose project is gone stays at the end, loose.
//
// Grouping changes only what the bar shows: a.tabs keeps the open order, so
// closing a tab and reopening it still appends it where it was opened.

import (
	"slices"
)

// tabBarEntry is one tab in the bar and whether a group divider goes before
// it.
type tabBarEntry struct {
	ID      string
	Pinned  bool
	Group   string // the project the run belongs to, "" for a pinned or loose tab
	Divider bool
}

// tabBarEntriesOf is the order rule: pinned tabs, then project runs, then
// loose tabs. projectOf returns the project key of a tab, "" when it has
// none.
func tabBarEntriesOf(tabs, pins []string, projectOf func(id string) string) []tabBarEntry {
	open := make(map[string]bool, len(tabs))
	for _, id := range tabs {
		open[id] = true
	}
	seen := make(map[string]bool, len(tabs))
	var out []tabBarEntry
	for _, id := range pins {
		if !open[id] || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, tabBarEntry{ID: id, Pinned: true})
	}
	var groups []string
	byProject := map[string][]string{}
	var loose []string
	for _, id := range tabs {
		if seen[id] {
			continue
		}
		key := projectOf(id)
		if key == "" {
			loose = append(loose, id)
			continue
		}
		if _, ok := byProject[key]; !ok {
			groups = append(groups, key)
		}
		byProject[key] = append(byProject[key], id)
	}
	for _, key := range groups {
		for _, id := range byProject[key] {
			out = append(out, tabBarEntry{ID: id, Group: key})
		}
	}
	for _, id := range loose {
		out = append(out, tabBarEntry{ID: id})
	}
	// A divider marks where a run starts and ends; two loose tabs side by
	// side stay together.
	for i := 1; i < len(out); i++ {
		prev, cur := out[i-1].Group, out[i].Group
		if prev != cur && (prev != "" || cur != "") {
			out[i].Divider = true
		}
	}
	return out
}

// tabBarEntries reads the bar as it shows now.
func (a *app) tabBarEntries() []tabBarEntry {
	return tabBarEntriesOf(a.tabs.Get(), a.tabPins.Get(), a.tabProjectKey)
}

// tabProjectKey is a tab's project, "" when its session is not loaded or
// its folder left the rail.
func (a *app) tabProjectKey(id string) string {
	s := a.byID[id]
	if s == nil {
		return ""
	}
	if ws := a.workspaceFor(s.Target, s.WS); ws != nil {
		return ws.key()
	}
	return ""
}

// tabBarOrder is the order the bar shows, for cycling and the close
// actions that speak of left and right.
func (a *app) tabBarOrder() []string {
	entries := a.tabBarEntries()
	order := make([]string, 0, len(entries))
	for _, entry := range entries {
		order = append(order, entry.ID)
	}
	return order
}

// isPinnedTab reports whether a tab is kept at the front.
func (a *app) isPinnedTab(id string) bool {
	return id != "" && slices.Contains(a.tabPins.Get(), id)
}

// togglePinTab keeps a tab at the front, or lets it rejoin its project. A
// preview is promoted on the way, so pinning never leaves a temporary tab.
func (a *app) togglePinTab(id string) {
	if id == "" {
		return
	}
	pins := a.tabPins.GetUntracked()
	if slices.Contains(pins, id) {
		a.tabPins.Set(slices.DeleteFunc(slices.Clone(pins), func(p string) bool { return p == id }))
	} else {
		if a.isPreviewTab(id) {
			a.previewTab.Set("")
		}
		if !slices.Contains(a.tabs.GetUntracked(), id) {
			a.addTab(id)
		}
		a.tabPins.Set(append(slices.Clone(pins), id))
	}
	a.remember()
}

// forgetTabPin drops a pin whose session is gone.
func (a *app) forgetTabPin(id string) {
	pins := a.tabPins.GetUntracked()
	if !slices.Contains(pins, id) {
		return
	}
	a.tabPins.Set(slices.DeleteFunc(slices.Clone(pins), func(p string) bool { return p == id }))
}
