//go:build !js && !android && !ios

package workbench

import "github.com/nsgo-dev/nsgo/core"

// Fixtures can construct state directly; production Root prepares the store
// on a worker before creating the graph's app state.
func newApp(cx *core.Scope) *app {
	return newAppWithStore(cx, prepareAppStore(appDataDir(cx)))
}

func (a *app) loadFavorites() []favoriteEntry {
	return readFavorites(a.favoritesPath())
}

func (a *app) loadTasks() {
	a.applyTasks(readTasksFile(a.tasksPath()))
}

func (a *app) loadAnnouncements() {
	a.applyAnnouncementCache(readAnnouncementCache(a.announceCachePath()))
}
