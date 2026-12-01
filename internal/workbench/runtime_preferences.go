//go:build !js && !android && !ios

package workbench

import (
	"runtime"
	"strings"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui"
)

type piInstallState struct {
	Stage string
	Error string
}

func (s piInstallState) running() bool { return s.Stage != "" }

func (info envInfo) needsPi() bool {
	return info.Probed && !info.Probing && (info.PiPath == "" || info.PiError != "")
}

func (a *app) savePiExecutable(path string) {
	if path == a.cfg.PiExecutable {
		return
	}
	a.cfg.PiExecutable = path
	if a.st != nil {
		a.st.change(func(c *config) { c.PiExecutable = path })
		a.saveConfigAsync()
	}
	a.bumpSettings()
}

func (a *app) setPiExecutable(path string) {
	if a.piInstall.GetUntracked().running() {
		return
	}
	a.savePiExecutable(strings.TrimSpace(path))
	info := a.env.GetUntracked()
	info.PiPath, info.PiVersion, info.PiError, info.PiManaged = "", "", "", false
	a.env.Set(info)
	a.reprobePiRuntime()
}

// reprobePiRuntime refreshes the local executable independently of add-ons,
// remote hosts, and open sessions.
func (a *app) reprobePiRuntime() {
	if a.piInstall.GetUntracked().running() {
		return
	}
	executable := a.cfg.PiExecutable
	info := a.env.GetUntracked()
	if a.st != nil {
		info.AppDir = a.st.dir
	}
	info.Probing = true
	a.env.Set(info)
	a.piProbeGen++
	gen := a.piProbeGen
	go func() {
		result := probeLocalPi(info, executable)
		a.cx.Post(func() {
			if gen == a.piProbeGen {
				a.publishPiProbe(result)
			}
		})
	}()
}

func (a *app) publishPiProbe(result envInfo) {
	next := a.env.GetUntracked()
	next.PiPath, next.PiVersion, next.PiError = result.PiPath, result.PiVersion, result.PiError
	next.PiManaged, next.Probed, next.Probing = result.PiManaged, true, false
	a.env.Set(next)
	if a.providers != nil {
		path := result.PiPath
		if result.PiError != "" {
			path = ""
		}
		a.loadProviders(path)
	}
}

func (a *app) installPiRuntime(openChat bool) {
	if !a.env.GetUntracked().needsPi() || a.piInstall.GetUntracked().running() || a.piUpdate.GetUntracked().Updating || a.st == nil {
		return
	}
	if _, ok := piNodeDistributions[runtime.GOOS+"/"+runtime.GOARCH]; !ok {
		return
	}
	a.piInstall.Set(piInstallState{Stage: apptext.T("正在下载 Node.js…")})
	appDir := a.st.dir
	go func() {
		ctx, cancel := a.piPackageContext()
		defer cancel()
		path, version, err := installManagedPi(ctx, appDir, func(stage string) {
			a.cx.Post(func() { a.piInstall.Set(piInstallState{Stage: stage}) })
		})
		a.cx.Post(func() {
			if err != nil {
				a.piInstall.Set(piInstallState{Error: err.Error()})
				return
			}
			a.piProbeGen++
			a.savePiExecutable("")
			a.publishPiProbe(envInfo{PiPath: path, PiVersion: version, PiManaged: true})
			a.piInstall.Set(piInstallState{})
			a.toast(ui.ToastSuccess, "pi 已就绪", "")
			if openChat && a.activeID.GetUntracked() == "" && a.activePane.GetUntracked() == "" {
				a.openChat()
			}
		})
	}()
}
