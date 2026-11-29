//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

// offerCommitMessage keeps a generated message recoverable when the user
// edited the commit box while the model was working.
func (a *app) offerCommitMessage(before, after string) {
	if after == "" || before == after {
		return
	}
	change := &viewkit.DraftChange{Before: before, After: after}
	if a.git.msg.GetUntracked() == before {
		a.git.msg.Set(after)
		change.Applied = true
	}
	a.git.msgChange.Set(change)
}

func (a *app) commitDraftChangeBar() core.Node {
	return viewkit.DraftChangeBar{
		Change: a.git.msgChange.Get, Draft: a.git.msg.Get,
		OnApply: func() {
			change := a.git.msgChange.GetUntracked()
			if change == nil || change.Applied {
				return
			}
			a.git.msgChange.Set(&viewkit.DraftChange{Before: a.git.msg.GetUntracked(), After: change.After, Applied: true})
			a.git.msg.Set(change.After)
		},
		OnUndo: func() {
			change := a.git.msgChange.GetUntracked()
			if change == nil || !change.Applied || a.git.msg.GetUntracked() != change.After {
				return
			}
			a.git.msg.Set(change.Before)
			a.git.msgChange.Set(nil)
		},
		OnDismiss: func() { a.git.msgChange.Set(nil) },
		OnCopy:    func(text string) { a.cx.SetClipboard(text) },
	}
}
