//go:build !js && !android && !ios

package workbench

import (
	"context"
	"strings"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/desktop"
	"github.com/nsgo-dev/nsgo/ui"
)

const searchDebounce = 250 * time.Millisecond
const searchVisibleLimit = 60

// searchWarmDelay lets the window and its workspaces settle before the first
// build, so the index reads the roots the config load produced.
const searchWarmDelay = 5 * time.Second

// searchRefreshEvery looks for sessions written since the last build. A round
// costs metadata alone unless something changed, so it buys freshness cheaply;
// half an hour is enough because a changed library is rebuilt on the next round
// and a search never waits for it.
const searchRefreshEvery = 30 * time.Minute

// searchHiddenRetry is how soon a round skipped for a minimized or hidden
// window looks again: metadata only, and the index catches up the moment the
// window is back instead of half an hour later.
const searchHiddenRetry = time.Minute

// A result belongs to one run. Rows keep its identity so a late press
// cannot open a session from a query that has already been replaced.
type searchResult struct {
	query string
	hits  []searchHit
}

// startSearchIndexWarm builds the index after startup on its own and keeps
// it fresh, so opening the palette no longer waits for the whole history.
// A round while the window is away is skipped and looked at again soon after:
// reading the sessions of a window nobody sees costs disk for nothing.
func (a *app) startSearchIndexWarm() {
	var tick func()
	tick = func() {
		wait := searchRefreshEvery
		if a.searchShowing() {
			a.warmSearchIndex()
		} else {
			wait = searchHiddenRetry
		}
		a.cx.AfterFunc(wait, tick)
	}
	a.cx.AfterFunc(searchWarmDelay, tick)
}

// searchShowing is whether the disk is worth reading now: the window is up and
// neither minimized nor hidden to the tray. A target with no window of its own,
// as in tests, counts as showing.
func (a *app) searchShowing() bool {
	if w := a.window(); w != nil && !w.Visible() {
		return false
	}
	return !desktop.Minimized(a.cx)
}

// warmSearchIndex rebuilds without a palette waiting on it: one already
// scanning the published slice finishes on it, and the next query reads the
// new one. Nothing here raises the palette's spinner.
func (a *app) warmSearchIndex() {
	if a.searchWarming {
		return
	}
	a.buildIndexAsync()
}

// loadSearchIndex builds for a palette that is opening without an index: the
// palette keeps its spinner up until the first one lands, including when a
// background build is already on its way.
func (a *app) loadSearchIndex() {
	if a.searchIndexed {
		return
	}
	a.searchBusy.Set(true)
	if !a.searchWarming {
		a.buildIndexAsync()
	}
}

// searchRoots is where the index reads from, gathered on the UI thread.
func (a *app) searchRoots() ([]string, string) {
	var roots []string
	if a.st != nil {
		roots = append(roots, a.st.sessions)
	}
	projects, archiveDir := a.localProjectPaths(), a.acpArchiveDir()
	return uniqueSessionRoots(append(roots, piSessionRoots(projects)...)...), archiveDir
}

// buildIndexAsync reads the sessions off the UI thread and publishes them. It
// lists first and compares the listing's stamp with the published one: an
// unchanged library keeps the index it already has, so a periodic round costs
// metadata instead of reading every session again.
func (a *app) buildIndexAsync() {
	a.searchWarming = true
	roots, archiveDir := a.searchRoots()
	stamp, indexed := a.searchStamp, a.searchIndexed
	go func() {
		src := collectSearchSources(roots, archiveDir)
		next := src.stamp()
		if indexed && next == stamp {
			a.cx.Post(func() {
				a.searchWarming = false
				// A rebuild was asked for while this round ran, after the
				// index had been marked stale: it builds now instead.
				if !a.searchIndexed {
					a.loadSearchIndex()
				}
			})
			return
		}
		docs := src.docs()
		a.cx.Post(func() {
			// Once published, the slice is read-only. An active query can
			// finish scanning it while a later build prepares its own slice.
			a.searchDocs = docs
			a.searchIndexed = true
			a.searchStamp = next
			a.searchWarming = false
			a.searchBusy.Set(false)
			// A palette still waiting on its first index runs its query now;
			// one already showing results keeps them.
			a.runSearch()
		})
	}()
}

func (a *app) openSearch() {
	a.invalidateSearch()
	a.searchText.Set("")
	a.searchPick.Set(0)
	a.searchOpen.Set(true)
	a.loadSearchIndex()
}

func (a *app) closeSearch() {
	a.searchOpen.Set(false)
	a.invalidateSearch()
	a.searchPick.Set(0)
	// The rail list narrowed behind the palette; it goes back with it.
	if a.filter.GetUntracked() != "" {
		a.filter.Set("")
	}
	if a.searchText.GetUntracked() != "" {
		a.searchText.Set("")
	}
}

// clearSearch empties the query and keeps the keyboard in the field.
func (a *app) clearSearch() {
	a.setSearchQuery("")
	if a.searchInput != nil {
		a.searchInput.Focus()
	}
}

// searchFieldRef is the palette's field, made on first use.
func (a *app) searchFieldRef() *core.Ref {
	if a.searchInput == nil {
		a.searchInput = new(core.Ref)
	}
	return a.searchInput
}

func (a *app) rebuildSearch() {
	a.invalidateSearch()
	a.searchIndexed = false
	a.loadSearchIndex()
}

func (a *app) stopSearchTimer() {
	if a.searchTimer != nil {
		a.searchTimer()
		a.searchTimer = nil
	}
}

func (a *app) invalidateSearch() {
	a.stopSearchTimer()
	if a.searchCancel != nil {
		a.searchCancel()
		a.searchCancel = nil
	}
	a.searchEnter = false
	a.searchResults.Set(nil)
}

func (a *app) setSearchQuery(value string) {
	if value == a.searchText.GetUntracked() {
		return
	}
	a.invalidateSearch()
	a.searchText.Set(value)
	a.searchPick.Set(0)
	// The rail keeps its title filter, and the palette is what drives it
	// now: the list behind reads as the search's backdrop.
	a.filter.Set(strings.TrimSpace(value))
	if strings.TrimSpace(value) != "" {
		a.searchTimer = a.cx.AfterFunc(searchDebounce, a.runSearch)
	}
}

// moveSearchPick steps the highlighted result, as the command palette's
// arrow keys do, and stays inside the results.
func (a *app) moveSearchPick(by int) {
	result := a.searchResults.GetUntracked()
	if result == nil {
		return
	}
	hits := result.visible(a.searchScope.GetUntracked())
	if len(hits) == 0 {
		return
	}
	pick := a.searchPick.GetUntracked() + by
	pick = max(0, min(pick, len(hits)-1))
	a.searchPick.Set(pick)
}

// runSearch moves matching off the UI thread. Enter bypasses the debounce
// but still waits for the result of the current query.
func (a *app) runSearch() {
	a.stopSearchTimer()
	query := strings.TrimSpace(a.searchText.GetUntracked())
	if !a.searchOpen.GetUntracked() || query == "" || a.searchResults.GetUntracked() != nil || a.searchCancel != nil {
		return
	}
	if !a.searchIndexed {
		a.loadSearchIndex()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.searchCancel = cancel
	docs := a.searchDocs
	go func() {
		result := &searchResult{query: query, hits: matchSearch(ctx, docs, query, 0)}
		a.cx.Post(func() {
			if ctx.Err() != nil || !a.searchOpen.GetUntracked() || strings.TrimSpace(a.searchText.GetUntracked()) != query {
				return
			}
			cancel()
			a.searchCancel = nil
			a.searchResults.Set(result)
			a.searchPick.Set(0)
			if a.searchEnter {
				a.searchEnter = false
				a.openSearchTop()
			}
		})
	}()
}

func (a *app) openSearchTop() {
	if result := a.searchResults.GetUntracked(); result != nil {
		hits := result.visible(a.searchScope.GetUntracked())
		if len(hits) > 0 {
			a.chooseSearchHit(result, hits[max(0, min(a.searchPick.GetUntracked(), len(hits)-1))])
		}
		return
	}
	if strings.TrimSpace(a.searchText.GetUntracked()) != "" {
		a.searchEnter = true
		a.runSearch()
	}
}

func (a *app) submitSearch(query string) {
	if query != a.searchText.GetUntracked() {
		a.setSearchQuery(query)
	}
	a.openSearchTop()
}

func (h searchHit) inScope(scope string) bool {
	switch scope {
	case "title":
		return h.InTitle
	case "body":
		return h.Count > 0
	default:
		return true
	}
}

func (result *searchResult) visible(scope string) []searchHit {
	hits := make([]searchHit, 0, len(result.hits))
	for _, hit := range result.hits {
		if hit.inScope(scope) {
			hits = append(hits, hit)
		}
	}
	return hits
}

func (a *app) rememberSearch(query string) {
	query = strings.TrimSpace(query)
	if query == "" {
		return
	}
	list := []string{query}
	for _, q := range a.cfg.RecentSearches {
		if q != query {
			list = append(list, q)
		}
	}
	if len(list) > 8 {
		list = list[:8]
	}
	a.cfg.RecentSearches = list
	a.searchRev.Update(func(n int) int { return n + 1 })
	if a.st != nil {
		a.st.edit(func(c *config) { c.RecentSearches = append([]string(nil), list...) })
	}
}

func (a *app) clearSearches() {
	a.cfg.RecentSearches = nil
	a.searchRev.Update(func(n int) int { return n + 1 })
	if a.st != nil {
		a.st.edit(func(c *config) { c.RecentSearches = nil })
	}
}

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
	if s := a.loadACPArchiveFile(hit.File); s != nil {
		a.selectSession(s)
		return
	}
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
