//go:build !js && !android && !ios

package workbench

import (
	"context"
	"path/filepath"

	"github.com/nsgo-dev/nsgo/core"
)

type agentFileSnapshot struct {
	list   []agentPersona
	custom map[string]bool
}

// Each mounted control owns its file read. Plugin contributions remain owned
// by a.plugins and are merged on the UI graph, never read by the worker.
func (a *app) agentFileChoices(cx *core.Scope, enabled func() bool) *core.Resource[agentFileSnapshot] {
	return core.NewResource(cx, func() (string, bool) {
		if !enabled() {
			return "", false
		}
		if a.agentManageRev != nil {
			a.agentManageRev.Get()
		}
		return a.agentsDir(), true
	}, readAgentChoices)
}

func readAgentChoices(ctx context.Context, dir string, _ core.ResourceInfo) (agentFileSnapshot, error) {
	if err := ctx.Err(); err != nil {
		return agentFileSnapshot{}, err
	}
	out := agentFileSnapshot{list: readAgentList(dir), custom: map[string]bool{}}
	if dir != "" {
		for _, p := range readCustomAgents(filepath.Join(dir, "custom.json")) {
			out.custom[p.ID] = true
		}
	}
	return out, ctx.Err()
}

func (a *app) agentOptions(choices *core.Resource[agentFileSnapshot]) []agentPersona {
	if a.plugins != nil {
		a.plugins.Get()
	}
	if choices.Loading() {
		return nil
	}
	snapshot, _ := choices.Get()
	return a.withPluginAgents(snapshot.list)
}

// A name may retain the last published value while refreshing, but actions
// use agentOptions so old instructions cannot be selected during a read.
func (a *app) agentChoice(choices *core.Resource[agentFileSnapshot], id string) *agentPersona {
	if a.plugins != nil {
		a.plugins.Get()
	}
	snapshot, _ := choices.Get()
	for _, p := range a.withPluginAgents(snapshot.list) {
		if p.ID == id {
			return &p
		}
	}
	return nil
}
