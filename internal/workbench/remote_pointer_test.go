//go:build !js && !android && !ios

package workbench

import (
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
)

func TestRemoteSettingsNativePointer(t *testing.T) {
	built, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, built, built.openSettingsPane)
	screen.WaitFor("id:settings-tab-remote", 10*time.Second)
	screen.Press("id:settings-tab-remote")
	screen.WaitFor("id:remote-enabled", 5*time.Second)
	screen.WaitFor("id:remote-tailcat-check", 15*time.Second)
	screen.Scroll("id:settings-page", 220)
	if screen.Find("id:settings-page").Offset.Y <= 0 {
		t.Fatal("remote settings did not scroll")
	}
	scroll := screen.Find("id:settings-page")
	frame := scroll.WindowFrame()
	at := core.Point{X: frame.Origin.X + frame.Size.Width - 4, Y: frame.Origin.Y + frame.Size.Height/2}
	screen.MouseDownAt("id:settings-page", at, core.MouseButtonLeft)
	onNativeUI(t, screen, built, func() {
		built.remote.state.Update(func(v remoteView) remoteView {
			v.Detecting = !v.Detecting
			return v
		})
	})
	screen.MouseUpAt("id:settings-page", at, core.MouseButtonLeft)
	if got := screen.Find("id:settings-page").ID; got != scroll.ID {
		t.Fatalf("background detection replaced the scroll view during the pointer sequence: before=%v, after=%v", scroll.ID, got)
	}
	screen.Press("id:settings-tab-general")
	screen.WaitFor("id:language-select", 5*time.Second)
	screen.Press("id:settings-tab-remote")
	screen.WaitFor("id:remote-enabled", 5*time.Second)
	screen.WaitFor("id:remote-tailcat-check", 15*time.Second)
	screen.ScrollIntoView("id:remote-tailcat-check")
	screen.Press("id:remote-tailcat-check")
	screen.Press("id:settings-done")
	screen.WaitForGone("id:settings-tab-remote", 5*time.Second)
}
