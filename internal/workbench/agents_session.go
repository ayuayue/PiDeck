//go:build !js && !android && !ios

package workbench

import (
	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui"
)

// newPersonaSession binds the active session, or creates one using the
// selected backend. ACP preset files are read before graph publication.
func (a *app) newPersonaSession(p agentPersona) {
	if a.agentApply.GetUntracked() {
		s := a.active()
		if s == nil {
			a.toast(ui.ToastInfo, "先打开一个会话", "再给它选智能体。")
			return
		}
		a.setPersona(s, p.ID)
		a.agentApply.Set(false)
		a.agentOpen.Set(false)
		a.toast(ui.ToastInfo, apptext.T("已启用 ")+apptext.T(p.Name), apptext.T(p.Description))
		return
	}
	finish := func(s *session) {
		if s == nil {
			return
		}
		a.setPersona(s, p.ID)
		s.title.Set(apptext.T(p.Name))
		if a.st != nil {
			a.st.edit(func(c *config) {
				if c.Titles == nil {
					c.Titles = map[string]string{}
				}
				c.Titles[s.ID] = p.Name
			})
		}
		a.toast(ui.ToastInfo, apptext.T("已启用 ")+apptext.T(p.Name), apptext.T(p.Description))
	}
	if a.agentBackend.GetUntracked() != "acp" {
		if ws := a.activeWorkspace(); ws != nil {
			finish(a.newProjectSession(ws))
		} else {
			finish(a.openChat())
		}
		return
	}
	ws := a.activeWorkspace()
	if ws == nil {
		a.toast(ui.ToastInfo, "先选一个项目", "ACP 会话要在项目里运行。")
		return
	}
	id, dir, cx := ws.ACPPreset, a.acpDir(), a.cx
	go func() {
		list := readACPPresetList(dir)
		preset := acpPresetIn(list, id)
		if preset == nil && len(list) > 0 {
			preset = &list[0]
		}
		cx.Post(func() {
			if a.activeWorkspace() != ws || ws.ACPPreset != id ||
				a.agentBackend.GetUntracked() != "acp" || a.agentApply.GetUntracked() {
				return
			}
			if preset == nil {
				a.toast(ui.ToastError, "没有 ACP 预设", "先在设置里添加一个 ACP 命令。")
				return
			}
			finish(a.newACPSession(ws, *preset))
		})
	}()
}
