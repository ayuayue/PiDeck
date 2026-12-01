//go:build !js && !android && !ios

package workbench

import "github.com/nsgo-dev/nsgo/core"

// Fixtures can construct state directly; production Root prepares the store
// on a worker before creating the graph's app state.
func newApp(cx *core.Scope) *app {
	dir := appDataDir(cx)
	st, err := newStore(dir)
	return newAppWithStore(cx, &appStoreResult{dir: dir, store: st, err: err})
}
