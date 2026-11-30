//go:build !js && !android && !ios

package workbench

import (
	"context"
	"strings"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// relayProbe belongs to one mounted remote settings page. Editing its address
// or leaving the page cancels the dial and invalidates already posted results.
type relayProbe struct {
	busy       *core.Signal[bool]
	generation uint64
	cancel     context.CancelFunc
}

func newRelayProbe(cx *core.Scope) *relayProbe {
	probe := &relayProbe{busy: core.NewSignal(cx, false)}
	cx.Cleanup(probe.invalidate)
	return probe
}

func (p *relayProbe) invalidate() {
	p.generation++
	if p.cancel != nil {
		p.cancel()
		p.cancel = nil
	}
	p.busy.Set(false)
}

// testRelay checks the draft without changing the active tunnel or pairing.
func (a *app) testRelay(probe *relayProbe) {
	if probe.busy.GetUntracked() || a.remote == nil {
		return
	}
	source := a.cfg.RemoteRelayURL
	raw := strings.TrimSpace(source)
	if raw == "" {
		a.toast(ui.ToastError, "中继不可用", "先填写中继地址")
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	probe.cancel = cancel
	probe.generation++
	generation := probe.generation
	probe.busy.Set(true)
	host, post := a.remote, a.cx
	go func() {
		err := host.probeRelay(ctx, raw)
		cancel()
		post.Post(func() {
			if generation != probe.generation {
				return
			}
			probe.cancel = nil
			probe.busy.Set(false)
			if a.remote != host || a.cfg.RemoteRelayURL != source {
				return
			}
			if err != nil {
				a.toast(ui.ToastError, "中继不可用", err.Error())
				return
			}
			a.toast(ui.ToastSuccess, "中继可用", "已连上中继，可以打开开关了")
		})
	}()
}
