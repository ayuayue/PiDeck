//go:build !js && !android && !ios

package workbench

import (
	"context"

	"github.com/nsgo-dev/nsgo/core"
)

// Mounted controls own their reads; disabling or unmounting cancels them.
// A manager refresh invalidates any names or commands already read.
func (a *app) acpPresetChoices(cx *core.Scope, enabled func() bool) *core.Resource[[]acpPreset] {
	return core.NewResource(cx, func() (string, bool) {
		if !enabled() {
			return "", false
		}
		if a.acpManager != nil {
			a.acpManager.Get()
		}
		return a.acpDir(), true
	}, readACPPresetChoices)
}

func readACPPresetChoices(ctx context.Context, dir string, _ core.ResourceInfo) ([]acpPreset, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	presets := readACPPresetList(dir)
	return presets, ctx.Err()
}

// Names may keep their last value during a refresh; launch choices must wait
// for the current file read so an old command cannot be selected.
func acpPresetOptions(choices *core.Resource[[]acpPreset]) []acpPreset {
	if choices.Loading() {
		return nil
	}
	presets, _ := choices.Get()
	return presets
}

func acpPresetChoice(choices *core.Resource[[]acpPreset], id string) *acpPreset {
	if id == codexNativeID {
		preset := nativeCodexPreset()
		return &preset
	}
	presets, _ := choices.Get()
	for _, p := range presets {
		if p.ID == id {
			return &p
		}
	}
	return nil
}
