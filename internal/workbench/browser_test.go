//go:build !js && !android && !ios

package workbench

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestBrowserURL(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
		ok   bool
	}{
		{name: "https", in: "https://example.com/docs", want: "https://example.com/docs", ok: true},
		{name: "http", in: "http://localhost:3000/", want: "http://localhost:3000/", ok: true},
		{name: "missing scheme", in: "  example.com/docs  ", want: "https://example.com/docs", ok: true},
		{name: "port without scheme", in: "127.0.0.1:8787", want: "https://127.0.0.1:8787", ok: true},
		{name: "protocol relative", in: "//example.com/docs", want: "https://example.com/docs", ok: true},
		{name: "http shorthand", in: "http:example.com", want: "http://example.com", ok: true},
		{name: "uppercase scheme", in: "HTTPS://example.com", want: "https://example.com", ok: true},
		{name: "query containing scheme", in: "example.com/search?next=https://other.example/path", want: "https://example.com/search?next=https://other.example/path", ok: true},
		{name: "localhost port", in: "localhost:3000/health", want: "https://localhost:3000/health", ok: true},
		{name: "unsupported scheme", in: "ftp://example.com", ok: false},
		{name: "script", in: "javascript:alert(1)", ok: false},
		{name: "data", in: "data:text/html,hello", ok: false},
		{name: "empty", in: "  ", ok: false},
		{name: "newline", in: "https://example.com\n/path", ok: false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := browserURL(tt.in)
			if tt.ok {
				if err != nil || got != tt.want {
					t.Fatalf("browserURL(%q) = %q, %v; want %q", tt.in, got, err, tt.want)
				}
				return
			}
			if err == nil {
				t.Fatalf("browserURL(%q) = %q, want an error", tt.in, got)
			}
		})
	}
}

func TestBrowserAddressSubmitLoadsURL(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	app := nsgotest.Start(t, Root, nsgotest.Size(1200, 800))
	app.Press("id:browser-toggle")
	app.WaitFor("id:browser-address", 5*time.Second)
	app.Type("id:browser-address", "example.com")
	app.Submit("id:browser-address")
	app.WaitFor("id:browser-webview", 5*time.Second)
	got := app.Find("id:browser-webview").Web.Source.Src
	if got != "https://example.com" {
		t.Fatalf("browser source = %q, want https://example.com", got)
	}

	app.Clear("id:browser-address")
	app.Type("id:browser-address", "http://example.org/path?next=https://other.example")
	app.Press("id:browser-go")
	app.WaitFor("id:browser-webview", 5*time.Second)
	got = app.Find("id:browser-webview").Web.Source.Src
	if got != "http://example.org/path?next=https://other.example" {
		t.Fatalf("button navigation source = %q, want query URL", got)
	}

	app.Clear("id:browser-address")
	app.Type("id:browser-address", "javascript:alert(1)")
	app.Press("id:browser-go")
	app.WaitFor("id:browser-error", 5*time.Second)
	if !app.Exists("text:请输入有效的 HTTP 或 HTTPS 地址。") {
		t.Fatal("invalid address did not show an error message")
	}
}

func TestBrowserActionValid(t *testing.T) {
	cases := []struct {
		name string
		kind string
		in   browserAction
		ok   bool
	}{
		{"click", "click", browserAction{Snapshot: "s"}, true},
		{"click last target", "click", browserAction{Snapshot: "s", Index: browserTargets - 1}, true},
		{"click past targets", "click", browserAction{Snapshot: "s", Index: browserTargets}, false},
		{"click without snapshot", "click", browserAction{Index: 0}, false},
		{"click with text", "click", browserAction{Snapshot: "s", Text: "x"}, false},
		{"type", "type", browserAction{Snapshot: "s", Text: "hello"}, true},
		{"type empty", "type", browserAction{Snapshot: "s"}, false},
		{"type tab", "type", browserAction{Snapshot: "s", Text: "name\tother"}, false},
		{"type newline", "type", browserAction{Snapshot: "s", Text: "name\n"}, false},
		{"type return", "type", browserAction{Snapshot: "s", Text: "name\r"}, false},
		{"type control", "type", browserAction{Snapshot: "s", Text: "name\x1b"}, false},
		{"type too long", "type", browserAction{Snapshot: "s", Text: strings.Repeat("x", browserTextMax+1)}, false},
		{"type with key", "type", browserAction{Snapshot: "s", Text: "x", Key: "Enter"}, false},
		{"select", "select", browserAction{Snapshot: "s", Value: "b"}, true},
		{"select empty", "select", browserAction{Snapshot: "s"}, false},
		{"select too long", "select", browserAction{Snapshot: "s", Value: strings.Repeat("x", browserValueMax+1)}, false},
		{"key enter", "key", browserAction{Snapshot: "s", Key: "Enter"}, true},
		{"key unlisted", "key", browserAction{Snapshot: "s", Key: "F5"}, false},
		{"unknown kind", "hover", browserAction{Snapshot: "s"}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			err := browserActionValid(c.kind, c.in)
			if (err == nil) != c.ok {
				t.Fatalf("browserActionValid(%q, %+v) = %v, want ok=%v", c.kind, c.in, err, c.ok)
			}
		})
	}
}

func TestBrowserScrollValid(t *testing.T) {
	cases := []struct {
		name      string
		direction string
		amount    int
		ok        bool
	}{
		{"down default", "down", 0, true},
		{"top", "top", 0, true},
		{"up bounded", "up", 2000, true},
		{"left", "left", 600, false},
		{"negative", "down", -1, false},
		{"too far", "down", 2001, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			err := browserScrollValid(c.direction, c.amount)
			if (err == nil) != c.ok {
				t.Fatalf("browserScrollValid(%q, %d) = %v, want ok=%v", c.direction, c.amount, err, c.ok)
			}
		})
	}
}

func TestBrowserActionGuardRejectsExpiredWork(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	project := t.TempDir()
	const page = "https://example.com/page"
	var a *app
	var s *session
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		s = a.makeSession(sessionMeta{ID: "browser-guard", Cwd: project}, localTarget)
		a.addWorkspace(project)
		a.cfg.TrustedProjects = []string{trustKey(a.workspaceOf(project))}
		a.activePane.Set(paneBrowser)
		a.browser.open.Set(true)
		return core.View{}
	})
	t.Cleanup(a.closeDiag)
	for _, change := range []string{"cancel", "revoke and reshare", "reload same page", "page loading", "session replaced"} {
		t.Run(change, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			screen.Post(func() {
				a.byID[s.ID] = s
				a.browser.owner.Set(s.ID)
				a.browser.origin = browserOrigin(page)
				a.browser.nav.Set(core.WebNavigation{URL: page})
				p := &browserApproval{snapshot: &browserSnapshot{URL: page}}
				valid := a.browserActionGuard(ctx, s, p)
				if !valid() {
					t.Fatal("a current browser lease was rejected")
				}
				switch change {
				case "cancel":
					cancel()
				case "revoke and reshare":
					a.revokeBrowser()
					a.browser.owner.Set(s.ID)
					a.browser.origin = browserOrigin(page)
				case "reload same page":
					a.navigateBrowser(page)
				case "page loading":
					a.browser.nav.Set(core.WebNavigation{URL: page, Loading: true})
				case "session replaced":
					delete(a.byID, s.ID)
				}
				if valid() {
					t.Fatalf("stale browser work remained authorized after %s", change)
				}
			})
			screen.Settle()
		})
	}
}

// Every action script must compare the page and the control again before it
// acts; an action chosen from an older snapshot cannot reach a newer page.
func TestBrowserScriptsReverifyThePageAndControl(t *testing.T) {
	p := &browserApproval{snapshot: &browserSnapshot{URL: "https://example.com/page"},
		target: browserTarget{Index: 3, Role: "button", Label: "Run"}, action: browserAction{Text: "hi", Value: "b"}}
	for name, script := range map[string]string{
		"point":  browserPointScript(p),
		"click":  browserClickScript(p),
		"focus":  browserFocusScript(p),
		"fill":   browserFillScript(p),
		"select": browserSelectScript(p),
	} {
		if !strings.Contains(script, `location.href !== request.url`) || !strings.Contains(script, "browserFind(request)") {
			t.Errorf("%s script does not re-verify the page and the control", name)
		}
	}
}
