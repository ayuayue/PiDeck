//go:build !js && !android && !ios

package workbench

import (
	"slices"
	"strings"
	"unicode/utf8"

	"example.com/pideck/internal/apptext"
)

func (a *app) chooseSessionAgent(source *session, preset *acpPreset) *session {
	if source == nil || a.byID[source.ID] != source || source.orchestrationID != "" || source.deleting {
		return nil
	}
	id, backend := "", "pi"
	if preset != nil {
		id, backend = preset.ID, "acp"
	}
	if id == source.acpPreset && backend == backendOf(source) {
		source.backendOpen.Set(false)
		return source
	}
	if id == codexNativeID && source.Target.remote() {
		return nil
	}
	if !a.backendLocked(source) {
		if source.File != "" && !source.loaded.GetUntracked() {
			return nil
		}
		a.switchBackend(source, backend, id, func() *acpPreset { return preset })
		return source
	}
	ws := a.workspaceFor(source.Target, source.WS)
	if ws == nil || source.historyLoading || source.agentStopping || source.retryPendingNow() ||
		source.busyNow() || !source.loaded.GetUntracked() || len(source.turns.GetUntracked()) == 0 {
		return nil
	}
	source.backendOpen.Set(false)
	draft := agentHandoffDraft(source.turns.GetUntracked(), source.draft.GetUntracked())
	child := a.blankSession(newSessionID(), ws, source.title.GetUntracked())
	if preset != nil {
		child.backend, child.acpPreset = "acp", id
	}
	child.draft.Set(draft)
	child.images.Set(slices.Clone(source.images.GetUntracked()))
	ws.Sessions.Update(func(sessions []*session) []*session { return append([]*session{child}, sessions...) })
	a.linkSession(child, source)
	a.addTab(child.ID)
	a.selectSession(child)
	a.sessionCreated(child, "handoff")
	return child
}

func agentHandoffDraft(turns []turn, draft string) string {
	const budget = 16 << 10
	cut := func(s string, n int) string {
		if len(s) <= n {
			return s
		}
		for n > 0 && !utf8.RuneStart(s[n]) {
			n--
		}
		return s[:n] + "…"
	}
	var excerpts []string
	remaining := budget
	for i := len(turns) - 1; i >= 0 && i >= len(turns)-12 && remaining > 256; i-- {
		t := turns[i]
		if t.System || t.running() {
			continue
		}
		reply := t.Final
		if reply == "" {
			for _, step := range slices.Backward(t.Steps) {
				if step.Text != "" {
					reply = step.Text
					break
				}
			}
		}
		if t.Prompt == "" && reply == "" {
			continue
		}
		excerpt := apptext.T("用户") + "\n" + cut(t.Prompt, min(remaining/2, 2500)) + "\n\n" +
			"Agent\n" + cut(reply, min(remaining/2, 3500))
		excerpts = append(excerpts, excerpt)
		remaining -= len(excerpt) + len("\n\n---\n\n")
	}
	if len(excerpts) == 0 {
		return draft
	}
	slices.Reverse(excerpts)
	header := apptext.T("以下是来自上一会话的背景记录。请根据记录后的请求继续。")
	return header + "\n\n" + strings.Join(excerpts, "\n\n---\n\n") +
		"\n\n---\n\n" + apptext.T("当前请求") + "\n\n" + draft
}
