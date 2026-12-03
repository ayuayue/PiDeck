//go:build !js && !android && !ios

package workbench

import (
	"context"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
)

const fixtureTailcatAddress = "tcFixture0123456789_abcdef"

func TestTailcatAddressFromCLI(t *testing.T) {
	for _, tc := range []struct {
		output string
		want   string
	}{
		{`{"listenAddr":"` + fixtureTailcatAddress + `"}` + "\n", fixtureTailcatAddress},
		{`{"listenAddr":"tcshort"}`, ""},
		{`{"listenAddr":"tcabcdefghijklmnop;another-command"}`, ""},
		{`{"listenAddr":"tcabcdefghijklmnop another-argument"}`, ""},
		{`{"listenAddr":"tc` + strings.Repeat("a", 8192) + `"}`, ""},
		{`{"version":"0.8.0"}`, ""},
		{"", ""},
	} {
		got, err := readTailcatAddress(strings.NewReader(tc.output))
		if got != tc.want || (err == nil) != (tc.want != "") {
			t.Errorf("readTailcatAddress for %d bytes = %q, %v, want %q", len(tc.output), got, err, tc.want)
		}
	}
}

func TestRemoteTailcatSetup(t *testing.T) {
	screen, a, _ := relayProbeFixture(t, "")
	h := a.remote
	press := func(action string) {
		t.Helper()
		selector := "id:remote-tailcat-" + action
		screen.ScrollIntoView(selector)
		screen.Press(selector)
	}
	screen.Post(func() { h.tailcat.view.Set(tailcatView{checked: true}) })
	screen.Settle()
	press("install")
	if len(screen.OpenedURLs) != 1 || screen.OpenedURLs[0] != tailcatInstallURL {
		t.Fatalf("install opened %v", screen.OpenedURLs)
	}

	screen.Post(func() {
		h.tailcat.view.Set(tailcatView{checked: true, path: "tailcat"})
	})
	screen.Settle()
	if !screen.Find("id:remote-tailcat-start").Props.Disabled {
		t.Fatal("tunnel can start while the remote service is stopped")
	}

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	screen.Post(func() {
		h.mu.Lock()
		h.token = "fixture"
		h.mu.Unlock()
		h.state.Update(func(v remoteView) remoteView { v.Running, v.Port = true, 8989; return v })
		h.tailcat.run = &tailcatRun{cancel: cancel}
		h.tailcat.view.Set(tailcatView{checked: true, path: "tailcat", phase: tailcatListening, port: 8989, address: fixtureTailcatAddress})
	})
	screen.Settle()
	press("command")
	if want := "tailcat forward --bind=127.0.0.1 " + fixtureTailcatAddress + " 18787:8989"; screen.Clipboard != want {
		t.Fatalf("copied command = %q, want %q", screen.Clipboard, want)
	}
	press("link")
	if want := "http://127.0.0.1:18787/?token=fixture"; screen.Clipboard != want {
		t.Fatalf("copied link = %q, want %q", screen.Clipboard, want)
	}
	screen.Post(h.stop)
	screen.WaitFor("text:"+apptext.T("正在停止 Tailcat 隧道…"), 5*time.Second)
	if ctx.Err() == nil || screen.Exists("id:remote-tailcat-link") {
		t.Fatal("stopping the remote service did not cancel and hide the tunnel")
	}
}
