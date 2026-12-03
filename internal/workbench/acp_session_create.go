//go:build !js && !android && !ios

package workbench

import "github.com/nsgo-dev/nsgo/ui"

// newACPSession starts a session driven by an external ACP agent.
func (a *app) newACPSession(ws *workspace, preset acpPreset) *session {
	if ws == nil {
		a.toast(ui.ToastInfo, "先选一个项目", "ACP 会话要在项目里运行。")
		return nil
	}
	title := preset.Name
	if preset.ID != codexNativeID {
		title = "ACP · " + title
	}
	s := a.blankSession("acp-"+newSessionID(), ws, title)
	s.backend = "acp"
	s.acpPreset = preset.ID
	if preset.ID != codexNativeID {
		ws.ACPPreset = preset.ID
		a.saveProjects()
	}
	ws.Sessions.Update(func(ss []*session) []*session { return append([]*session{s}, ss...) })
	a.addTab(s.ID)
	a.selectSession(s)
	a.sessionCreated(s, "acp")
	return s
}

// newACPSessionDefault starts the project's default ACP preset, or asks
// which one when it has none.
func (a *app) newACPSessionDefault() {
	ws := a.activeWorkspace()
	if ws == nil {
		a.toast(ui.ToastInfo, "先选一个项目", "ACP 会话要在项目里运行。")
		return
	}
	id, dir, cx := ws.ACPPreset, a.acpDir(), a.cx
	if id == "" {
		a.acpOpenDialog()
		return
	}
	go func() {
		preset := acpPresetIn(readACPPresetList(dir), id)
		cx.Post(func() {
			if a.activeWorkspace() != ws || ws.ACPPreset != id {
				return
			}
			if preset != nil {
				a.newACPSession(ws, *preset)
				return
			}
			a.acpOpenDialog()
		})
	}()
}
