//go:build !js && !android && !ios

package workbench

import (
	"sync"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui"
)

var securityPolicyWrites sync.WaitGroup

// setSecurityLevel publishes only confirmed policy writes. Accepted choices
// finish in order, including their config, before exit or a later choice.
func (a *app) setSecurityLevel(level string) {
	if _, ok := securityLevels[level]; !ok {
		return
	}
	cx, st, dir := a.cx, a.st, a.dataDir
	ctx := a.lifetime
	if ctx == nil {
		ctx = cx.Context()
	}
	previous := a.securityWriteTail
	done := make(chan struct{})
	a.securityWriteTail = done
	securityPolicyWrites.Add(1)
	go func() {
		defer securityPolicyWrites.Done()
		defer close(done)
		if previous != nil {
			<-previous
		}
		path := writeSecurityPolicyFile(dir, level)
		var saveErr error
		if path != "" && st != nil {
			st.change(func(c *config) { c.SecurityLevel = level })
			saveErr = st.save()
		}
		cx.Post(func() {
			if ctx.Err() != nil || a.st != st {
				return
			}
			if path == "" {
				a.toast(ui.ToastError, apptext.T("安全策略保存失败"), apptext.T("策略快照没有写入，扩展仍按上一份文件执行。"))
				return
			}
			securityPolicyPath = path
			a.cfg.SecurityLevel = level
			a.bumpSettings()
			if saveErr != nil {
				a.toast(ui.ToastError, apptext.T("保存失败"), saveErr.Error())
			}
		})
	}()
}
