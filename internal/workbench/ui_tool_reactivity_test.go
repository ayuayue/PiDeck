//go:build !js && !android && !ios

package workbench

import (
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestLiveToolRowRefreshesWhenDetailsArrive(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	now := built.cx.Now()
	onNativeUI(t, screen, built, func() {
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{{ID: "live-tool-refresh", Prompt: "读取文件", Status: chat.Running, Start: now}})
		sess.runningSig.Set(true)
		sess.liveTools.Set([]toolRun{{CallID: "live-read", Status: chat.Running, Start: now}})
	})
	screen.WaitFor("id:process-body", 5*time.Second)

	// The protocol can first announce a call with only its id, then provide
	// its name and arguments. The mounted row must update without remounting
	// the transcript or switching away from this session.
	onNativeUI(t, screen, built, func() {
		sess.liveTools.Set([]toolRun{{CallID: "live-read", Name: "read", Action: "读取",
			Detail: "reactive-tool-target.txt", Status: chat.Running, Start: now}})
	})
	screen.WaitFor("id:process-body >> text:读取", 5*time.Second)
	screen.WaitFor("id:process-body >> text:reactive-tool-target.txt", 5*time.Second)
}
