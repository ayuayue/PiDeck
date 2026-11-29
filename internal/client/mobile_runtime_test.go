package client

import (
	"net/url"
	"strings"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func runtimeTestLink(address, token string) string {
	return "pideck-v2://runtime?" + url.Values{"address": {address}, "token": {token}}.Encode()
}

func TestMobileRuntimeLinkBoundary(t *testing.T) {
	token := strings.Repeat("a", 40)
	valid := runtimeTestLink("http://127.0.0.1:18789", token)
	address, got, err := parseRuntimeLink(valid)
	if err != nil || address != "http://127.0.0.1:18789" || got != token {
		t.Fatalf("valid link: address=%q error=%v", address, err)
	}
	for _, raw := range []string{
		runtimeTestLink("http://192.168.1.2:18789", token),
		runtimeTestLink("http://localhost:18789", token),
		runtimeTestLink("http://127.0.0.1:8787", token),
		runtimeTestLink("http://127.0.0.1:18789/api", token),
		runtimeTestLink("http://user@127.0.0.1:18789", token),
		runtimeTestLink("http://127.0.0.1:18789?token=other", token),
		runtimeTestLink("http://127.0.0.1:18789", "short"),
		runtimeTestLink("http://127.0.0.1:18789", token+"\r\n"),
		valid + "&token=duplicate", valid + "#fragment", valid + "&unknown=1",
		strings.Replace(valid, "pideck-v2:", "https:", 1),
	} {
		if _, _, err := parseRuntimeLink(raw); err == nil {
			t.Errorf("accepted untrusted runtime link %q", strings.ReplaceAll(raw, token, "[fixture]"))
		}
	}
}

func TestMobileRuntimeLinkRequiresConfirmation(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node { a = newMobileApp(cx); bindRuntimeLinks(a); return a.view() }, nsgotest.PendingAlerts())
	app.OpenLinks(runtimeTestLink("http://127.0.0.1:18789", strings.Repeat("a", 40)))
	if len(app.Alerts()) != 1 {
		t.Fatalf("confirmation alerts = %d", len(app.Alerts()))
	}
	if a.server.GetUntracked() != "" || a.busy.GetUntracked() {
		t.Fatal("link connected before confirmation")
	}
	app.Answer(0)
	if a.server.GetUntracked() != "" || a.busy.GetUntracked() {
		t.Fatal("declining a link changed the connection")
	}
}
