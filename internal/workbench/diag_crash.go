//go:build !js && !android && !ios

package workbench

import (
	"time"

	"example.com/pideck/internal/crashlog"
	"github.com/nsgo-dev/nsgo/core"
)

type crashSnapshot struct {
	path  string
	at    time.Time
	count int
}

func readCrashSnapshot(dir string) crashSnapshot {
	path, at, _ := crashlog.Latest(dir)
	return crashSnapshot{path: path, at: at, count: crashlog.Count(dir)}
}

func loadCrashSnapshot(cx *core.Scope, dir string, after func(crashSnapshot)) {
	ctx := cx.Context()
	go func() {
		snapshot := readCrashSnapshot(dir)
		if ctx.Err() != nil {
			return
		}
		cx.Post(func() {
			if ctx.Err() == nil {
				after(snapshot)
			}
		})
	}()
}
