//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
)

// offerDraftChange never writes through a draft edited during an async request.
// A late result stays with its source session until copied, applied or closed.
func (a *app) offerDraftChange(s *session, before, after string) {
	if s.deleting || a.byID[s.ID] != s || after == "" || before == after {
		return
	}
	change := &viewkit.DraftChange{Before: before, After: after}
	if s.draft.GetUntracked() == before {
		s.draft.Set(after)
		change.Applied = true
	}
	s.draftChange.Set(change)
}

func (a *app) applyDraftChange(s *session) {
	change := s.draftChange.GetUntracked()
	if change == nil || change.Applied || s.deleting {
		return
	}
	s.draftChange.Set(&viewkit.DraftChange{Before: s.draft.GetUntracked(), After: change.After, Applied: true})
	s.draft.Set(change.After)
}

func (a *app) undoDraftChange(s *session) {
	change := s.draftChange.GetUntracked()
	if change == nil || !change.Applied || s.deleting || s.draft.GetUntracked() != change.After {
		return
	}
	s.draft.Set(change.Before)
	s.draftChange.Set(nil)
}

// Recovery actions live in Tools instead of taking space above the input.
func (a *app) draftChangeActions(cx *core.Scope, s *session, open *core.Signal[bool]) core.Node {
	change := s.draftChange.Get()
	if change == nil {
		return nil
	}
	row := func(id string, icon func() *core.SVG, title, detail string, action func()) core.Node {
		node := composerRow(cx, icon, title, detail, false, false, func() { open.Set(false); action() })
		node.TestID = id
		return node
	}
	rows := []core.Node{
		composerDivider(cx),
		row("draft-change-copy", lucide.Copy, apptext.T("复制结果"), viewkit.FirstLine(change.After, 120), func() { a.cx.SetClipboard(change.After) }),
	}
	switch {
	case !change.Applied:
		rows = append(rows, row("draft-change-apply", lucide.Replace, apptext.T("替换草稿"), "", func() { a.applyDraftChange(s) }))
	case s.draft.Get() == change.After:
		rows = append(rows, row("draft-change-undo", lucide.Undo2, apptext.T("撤销"), "", func() { a.undoDraftChange(s) }))
	default:
		rows = append(rows, row("draft-change-original", lucide.Copy, apptext.T("复制原草稿"), "", func() { a.cx.SetClipboard(change.Before) }))
	}
	rows = append(rows, row("draft-change-dismiss", lucide.X, apptext.T("关闭"), "", func() { s.draftChange.Set(nil) }))
	return core.Group(rows)
}

// editTurnPrompt uses pi's existing branch projection; other backends only
// prepare a new message. Neither path rewrites an existing transcript.
func (a *app) editTurnPrompt(s *session, t turn) {
	if canBranchTurn(s, t) {
		a.forkSession(s, t.ID)
		return
	}
	a.restoreTurnDraft(s, t)
}

func (a *app) restoreTurnDraft(s *session, t turn) {
	// Only a blank composer is replaced automatically by a message action.
	// An occupied composer keeps its text and offers the explicit Replace.
	a.offerDraftChange(s, "", t.Prompt)
}
