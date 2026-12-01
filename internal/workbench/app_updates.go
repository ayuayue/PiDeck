//go:build !js && !android && !ios

package workbench

import (
	"runtime"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/updater"
)

const (
	piVersionCheckStartDelay = 30 * time.Second
	piVersionCheckInterval   = 24 * time.Hour
	piVersionCheckRetryDelay = time.Hour
	softwareUpdateRetryDelay = time.Hour
)

// startPiVersionChecks checks after startup settles, then once a day. A
// discovered release is announced once per installed/latest version pair.
func (a *app) startPiVersionChecks() {
	var check func()
	check = func() {
		next := piVersionCheckInterval
		if !a.checkPiVersion(true) {
			next = piVersionCheckRetryDelay
		}
		a.cx.AfterFunc(next, check)
	}
	a.cx.AfterFunc(piVersionCheckStartDelay, check)
}

// startSoftwareUpdateRetry revisits NSGo's daily schedule on Linux. Its
// failed-check backoff becomes due after an hour; NSGo otherwise notices
// that only on the next app activation.
func (a *app) startSoftwareUpdateRetry() {
	if runtime.GOOS != "linux" {
		return
	}
	var retry func()
	retry = func() {
		if a.cx.Env().Lifecycle() == core.LifecycleActive {
			updater.CheckDaily(a.cx)
		}
		a.cx.AfterFunc(softwareUpdateRetryDelay, retry)
	}
	a.cx.AfterFunc(softwareUpdateRetryDelay, retry)
}

// startSoftwareUpdateNotices follows native updater reports, including checks
// made outside this window. Keep the native updater as the version owner.
func (a *app) startSoftwareUpdateNotices() {
	var notified string
	a.cx.Effect(func() {
		state := updater.Status(a.cx)
		if state.Available == "" || state.Available == notified {
			return
		}
		notified = state.Available
		a.cx.Untrack(func() {
			a.toastAction(ui.ToastInfo, apptext.T("发现 PiDeck 新版本 %s", state.Available),
				apptext.T("已安装 %s，可更新至 %s。", brandVersion(), state.Available),
				"查看更新", func() { a.openUpdateSettings("about") })
		})
	})
}

const piUpdateNotificationID = "pideck:pi-update"
