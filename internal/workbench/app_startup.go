//go:build !js && !android && !ios

package workbench

import (
	"os"

	"github.com/nsgo-dev/nsgo/core"
)

type appStoreResult struct {
	dir   string
	store *store
	err   error
}

func appDataDir(cx *core.Scope) string {
	if custom := os.Getenv("PIDECK_V2_HOME"); custom != "" {
		return custom
	}
	return cx.DataDir()
}

func loadAppStore(cx *core.Scope, dir string, after func(*appStoreResult)) {
	ctx := cx.Context()
	go func() {
		if ctx.Err() != nil {
			return
		}
		st, err := newStore(dir)
		if ctx.Err() != nil {
			return
		}
		cx.Post(func() {
			if ctx.Err() == nil {
				after(&appStoreResult{dir: dir, store: st, err: err})
			}
		})
	}()
}
