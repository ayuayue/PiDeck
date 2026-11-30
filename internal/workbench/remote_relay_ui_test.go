//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"crypto/tls"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

// TestRemoteRelayLinkStaysOnScreen is the regression for a pairing link
// that ran past the panel: the text had no room to shrink, so it took its
// full length and pushed the copy and QR controls beyond the page edge,
// where they could not be reached.
func TestRemoteRelayLinkStaysOnScreen(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = newApp(cx)
		return built.view()
	}, nsgotest.Size(1320, 860))
	screen.Press("label:设置")
	screen.WaitFor("id:settings-tab-remote", 5*time.Second)
	screen.Press("id:settings-tab-remote")
	screen.WaitFor("id:remote-relay-url", 5*time.Second)

	// A real pairing link is a few hundred characters; the certificate is
	// only read for its fingerprint, so a stand-in is enough.
	onNativeUI(t, screen, built, func() {
		built.remote.mu.Lock()
		built.remote.relayURL = "wss://relay.example.com/v1/tunnel"
		built.remote.relayEnv = strings.Repeat("e", 48)
		built.remote.relayKey = strings.Repeat("k", 48)
		built.remote.relayCert = tls.Certificate{Certificate: [][]byte{bytes.Repeat([]byte{0x42}, 600)}}
		built.remote.token = strings.Repeat("t", 48)
		built.remote.mu.Unlock()
		// The page redraws off the state signal, and the link is read from
		// the host's fields at redraw: change the switch so it redraws.
		built.remote.state.Update(func(v remoteView) remoteView {
			v.RelayOn = true
			return v
		})
	})

	for _, selector := range []string{"id:remote-relay-link", "id:remote-relay-copy", "id:remote-relay-qr"} {
		screen.WaitFor(selector, 5*time.Second)
	}
	page := screen.Find("id:settings-page").Bounds()
	for _, selector := range []string{"id:remote-relay-link", "id:remote-relay-copy", "id:remote-relay-qr"} {
		box := screen.Find(selector).Bounds()
		if right := box.Origin.X + box.Size.Width; right > page.Origin.X+page.Size.Width {
			t.Errorf("%s ends at %.1fpt, past the page edge at %.1fpt", selector, right, page.Origin.X+page.Size.Width)
		}
	}

	// The controls have to work where they now sit, not just fit.
	screen.Press("id:remote-relay-copy")
	screen.WaitFor("text:已复制配对链接", 5*time.Second)

	// The dialog does not show the whole link either, so the code cannot
	// be the only way to carry it: copying from the dialog is the fallback.
	screen.Press("id:remote-relay-qr")
	screen.WaitFor("id:remote-qr-copy", 5*time.Second)
	screen.Press("id:remote-qr-copy")
	screen.WaitFor("text:已复制连接链接", 5*time.Second)
	shot(screen, "76-remote-relay-link")
}
