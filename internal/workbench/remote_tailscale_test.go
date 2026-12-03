//go:build !js && !android && !ios

package workbench

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
)

func TestParseTailscaleStatus(t *testing.T) {
	for _, tc := range []struct {
		name   string
		output string
		err    error
		want   tailscaleStatus
	}{
		{"stopped", `{"BackendState":"Stopped","TailscaleIPs":["100.64.0.1"]}`, nil, tailscaleStatus{State: tailscaleStopped}},
		{"login with exit error", `{"BackendState":"NeedsLogin"}`, errors.New("exit status 1"), tailscaleStatus{State: tailscaleNeedsLogin}},
		{"approval", `{"BackendState":"NeedsMachineAuth"}`, nil, tailscaleStatus{State: tailscaleNeedsApproval}},
		{"starting", `{"BackendState":"Starting"}`, nil, tailscaleStatus{State: tailscaleStarting}},
		{"prefer IPv4", `{"BackendState":"Running","Self":{"TailscaleIPs":["fd7a:115c:a1e0::1","100.64.0.2"]}}`, nil, tailscaleStatus{State: tailscaleConnected, Address: "100.64.0.2"}},
		{"top level address", `{"BackendState":"Running","TailscaleIPs":["100.64.0.3"],"Self":null}`, nil, tailscaleStatus{State: tailscaleConnected, Address: "100.64.0.3"}},
		{"IPv6 only", `{"BackendState":"Running","Self":{"TailscaleIPs":["fd7a:115c:a1e0::1"]}}`, nil, tailscaleStatus{State: tailscaleConnected, Address: "fd7a:115c:a1e0::1"}},
		{"no usable address", `{"BackendState":"Running","TailscaleIPs":["0.0.0.0","127.0.0.1","1.2.3.bad","fe80::1%eth0"]}`, nil, tailscaleStatus{State: tailscaleNoAddress}},
		{"command failure", "", errors.New("local service unavailable"), tailscaleStatus{State: tailscaleUnavailable, Error: "local service unavailable"}},
		{"invalid JSON", "invalid", nil, tailscaleStatus{State: tailscaleUnavailable}},
		{"unknown state", `{"BackendState":"Future","TailscaleIPs":["100.64.0.3"]}`, nil, tailscaleStatus{State: tailscaleUnavailable}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseTailscaleStatus([]byte(tc.output), tc.err); got != tc.want {
				t.Errorf("parseTailscaleStatus = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestRemoteTailscaleSetupAndPairing(t *testing.T) {
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, toaster: ui.NewToaster(cx), settingsRev: core.NewSignal(cx, 0),
			qrOpen: core.NewSignal(cx, false), qrLink: core.NewSignal(cx, "")}
		a.remote = newRemoteHost(a)
		a.remote.token = "fixture"
		return core.View{Style: ui.FillRest, Children: []core.Node{a.settingsRemote(), a.remoteQRDialog()}}
	}, nsgotest.Size(520, 720))

	update := func(status tailscaleStatus, detecting, running bool) {
		screen.Post(func() {
			a.remote.state.Update(func(v remoteView) remoteView {
				v.Tailscale, v.Detecting, v.Running = status, detecting, running
				return v
			})
		})
		screen.Settle()
	}
	press := func(id string) {
		t.Helper()
		selector := "id:" + id
		screen.ScrollIntoView(selector)
		screen.Press(selector)
	}

	update(tailscaleStatus{}, true, false)
	screen.WaitFor("text:"+apptext.T("检测中"), 5*time.Second)
	if screen.Exists("id:remote-tailscale-install") || !screen.Find("id:remote-tailscale-refresh").Props.Busy {
		t.Fatal("pending detection showed the installer or left refresh idle")
	}

	update(tailscaleStatus{State: tailscaleMissing}, false, false)
	press("remote-tailscale-install")
	update(tailscaleStatus{State: tailscaleNeedsLogin}, false, false)
	screen.WaitFor("text:"+apptext.T("等待登录"), 5*time.Second)
	press("remote-tailscale-guide")
	if want := []string{tailscaleDownloadURL, tailscaleSetupURL}; !slices.Equal(screen.OpenedURLs, want) {
		t.Fatalf("opened URLs = %v, want %v", screen.OpenedURLs, want)
	}

	update(tailscaleStatus{State: tailscaleNeedsApproval}, false, false)
	screen.WaitFor("text:"+apptext.T("等待设备审批"), 5*time.Second)
	status := tailscaleStatus{State: tailscaleConnected, Address: "fd7a:115c:a1e0::1"}
	update(status, false, false)
	screen.WaitFor("text:"+apptext.T("先在上方开启「允许手机连接」，再复制链接或扫码。"), 5*time.Second)
	for _, selector := range []string{"id:remote-tailscale", "id:remote-tailscale-qr"} {
		if !screen.Find(selector).Props.Disabled {
			t.Errorf("%s is enabled while the remote service is stopped", selector)
		}
	}

	update(status, false, true)
	press("remote-tailscale")
	const link = "http://[fd7a:115c:a1e0::1]:8787/?token=fixture"
	if screen.Clipboard != link {
		t.Fatalf("copied link = %q, want %q", screen.Clipboard, link)
	}
	press("remote-tailscale-qr")
	screen.WaitFor("id:remote-qr-copy", 5*time.Second)
	if a.qrLink.GetUntracked() != link || len(a.qrPNG) == 0 {
		t.Fatal("QR dialog did not receive the same link as Copy")
	}
}
