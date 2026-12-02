//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"errors"
	"path"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui"
)

const piRuntimeExtensionName = "pi-deck-runtime.ts"

func (s *session) resourcesReloading() bool {
	return s.engine != nil && s.reloadingResources == s.engine
}

func (s *session) canReloadResources() bool {
	if !s.canControlAgent() || s.backend == "acp" || !s.readySig.Get() || s.engine == nil || s.resourcesReloading() || s.busy() {
		return false
	}
	status := s.status.Get()
	return status != statusStarting && status != statusWaiting
}

func (a *app) reloadResources(s *session) {
	if !s.canReloadResources() || a.byID[s.ID] != s {
		return
	}
	if ws := a.workspaceFor(s.Target, s.WS); !a.projectTrusted(ws) {
		a.askTrust(ws, func() { a.reloadResources(s) })
		return
	}

	s.cancelPrewarm()
	s.prewarming = false
	c, previous := s.engine, s.status.GetUntracked()
	s.reloadingResources = c
	s.status.Set(statusWaiting)
	go func() {
		err := c.reloadResources()
		a.cx.Post(func() {
			if s.reloadingResources != c {
				return
			}
			s.reloadingResources = nil
			if s.deleting || a.byID[s.ID] != s || s.engine != c {
				return
			}
			if s.status.GetUntracked() == statusWaiting {
				s.status.Set(previous)
			}
			if err != nil {
				a.toast(ui.ToastError, apptext.T("重载失败"), err.Error())
				return
			}
			a.toast(ui.ToastSuccess, apptext.T("重载完成"), "")
		})
	}()
}

func (c *piClient) reloadResources() error {
	var state struct {
		IsStreaming         bool `json:"isStreaming"`
		IsCompacting        bool `json:"isCompacting"`
		PendingMessageCount int  `json:"pendingMessageCount"`
	}
	if err := c.call(map[string]any{"type": "get_state"}, &state, 5*time.Second); err != nil {
		return err
	}
	if state.IsStreaming || state.IsCompacting || state.PendingMessageCount > 0 {
		return errors.New(apptext.T("先等这一轮结束"))
	}

	var commands struct {
		Commands []struct {
			Name       string `json:"name"`
			Source     string `json:"source"`
			SourceInfo struct {
				Path string `json:"path"`
			} `json:"sourceInfo"`
		} `json:"commands"`
	}
	if err := c.call(map[string]any{"type": "get_commands"}, &commands, 5*time.Second); err != nil {
		return err
	}
	for _, cmd := range commands.Commands {
		if cmd.Source == "extension" && path.Base(strings.ReplaceAll(cmd.SourceInfo.Path, `\`, "/")) == piRuntimeExtensionName {
			name, _, _ := strings.Cut(cmd.Name, ":")
			if name == "reload" {
				return c.invokeResourceReload(cmd.Name)
			}
		}
	}
	return errors.New(apptext.T("pi 运行时扩展未提供 /reload。"))
}

// pi can acknowledge a handled command after reporting its exception as an event.
// The reader dispatches that event before delivering the prompt response.
type piResourceReload struct {
	path string
	err  string
}

func (c *piClient) invokeResourceReload(name string) error {
	reload := &piResourceReload{path: "command:" + name}
	c.mu.Lock()
	c.resourceReload = reload
	c.mu.Unlock()

	var reply struct {
		Disposition string `json:"disposition"`
	}
	err := c.call(map[string]any{"type": "prompt", "message": "/" + name}, &reply, 120*time.Second)

	c.mu.Lock()
	c.resourceReload = nil
	c.mu.Unlock()
	if err != nil {
		return err
	}
	if reload.err != "" {
		return errors.New(reload.err)
	}
	if reply.Disposition != "" && reply.Disposition != "handled" {
		return errors.New(apptext.T("pi 未执行重载命令。"))
	}
	return nil
}

func (c *piClient) captureResourceReloadError(line []byte) bool {
	var event struct {
		Path  string `json:"extensionPath"`
		Event string `json:"event"`
		Error string `json:"error"`
	}
	if json.Unmarshal(line, &event) != nil || event.Event != "command" {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.resourceReload == nil || c.resourceReload.path != event.Path {
		return false
	}
	c.resourceReload.err = event.Error
	return true
}
