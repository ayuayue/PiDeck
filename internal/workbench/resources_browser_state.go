//go:build !js && !android && !ios

package workbench

import (
	"context"

	"github.com/nsgo-dev/nsgo/core"
)

// Resource browsing state belongs to the app, so a refresh keeps the selected
// tab, search field and expanded item. Files and pi remain the resource owners.
type resourceViewState struct {
	tab      *core.Signal[string]
	query    *core.Signal[string]
	selected *core.Signal[string]
	window   *core.Signal[int]
	skills   catalogViewState
	ext      catalogViewState
	prompts  catalogViewState

	promptItems  *core.Signal[[]promptPackEntry]
	promptName   *core.Signal[string]
	promptDesc   *core.Signal[string]
	promptBody   *core.Signal[string]
	promptNew    *core.Signal[bool]
	promptBusy   *core.Signal[bool]
	promptErr    *core.Signal[string]
	packagesBusy *core.Signal[bool]
	packagesGen  uint64
}

type catalogViewState struct {
	query    *core.Signal[string]
	source   *core.Signal[string]
	selected *core.Signal[string]
	window   *core.Signal[int]
	total    *core.Signal[int]
	category *core.Signal[string]
	gen      uint64
	cancel   context.CancelFunc
}

func newCatalogView(cx *core.Scope, source string) catalogViewState {
	return catalogViewState{
		query: core.NewSignal(cx, ""), source: core.NewSignal(cx, source),
		selected: core.NewSignal(cx, ""), window: core.NewSignal(cx, 60),
		total: core.NewSignal(cx, 0), category: core.NewSignal(cx, ""),
	}
}

func (a *app) resourceBrowser() *resourceViewState {
	if a.resourceView == nil {
		cx := a.cx
		cx.Run(func() {
			a.resourceView = &resourceViewState{
				tab: core.NewSignal(cx, "skills"), query: core.NewSignal(cx, ""),
				selected: core.NewSignal(cx, ""), window: core.NewSignal(cx, 60),
				skills: newCatalogView(cx, "online"), ext: newCatalogView(cx, "browse"), prompts: newCatalogView(cx, "official"),
				promptItems: core.NewSignalFunc(cx, []promptPackEntry(nil), nil),
				promptName:  core.NewSignal(cx, ""), promptDesc: core.NewSignal(cx, ""), promptBody: core.NewSignal(cx, ""),
				promptNew: core.NewSignal(cx, false), promptBusy: core.NewSignal(cx, false), promptErr: core.NewSignal(cx, ""),
				packagesBusy: core.NewSignal(cx, false),
			}
			cx.Cleanup(func() {
				a.resourceView.skills.stop()
				a.resourceView.ext.stop()
				a.resourceView.prompts.stop()
			})
		})
	}
	return a.resourceView
}

func (v *catalogViewState) selectItem(id string) {
	if v.selected.GetUntracked() == id {
		v.selected.Set("")
	} else {
		v.selected.Set(id)
	}
}

func (v *catalogViewState) stop() {
	v.gen++
	if v.cancel != nil {
		v.cancel()
		v.cancel = nil
	}
}
