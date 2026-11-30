//go:build !js && !android && !ios

package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

// A local page proves native WebView evaluation and the approval boundary;
// no external page, agent account or paid service participates.
func TestNativeBrowserApprovalRoundTrip(t *testing.T) {
	if nsgotest.Target() == "" {
		t.Skip("requires a native WebView")
	}
	home, project := t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	if err := os.WriteFile(filepath.Join(home, "config.json"), []byte(`{"scanPi":false,"telemetryEnabled":false,"autoModelCatalog":false}`), 0o600); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write([]byte(`<html><head><title>Local browser fixture</title></head><body><button onclick="this.textContent='Done'">Run</button><input aria-label="Name"><select aria-label="Pick"><option value="a">Alpha</option><option value="b">Beta</option></select><div id="cover" style="display:none;position:fixed;inset:0;z-index:9999;background:white"></div><div style="height:1600px"></div></body></html>`))
	}))
	defer srv.Close()
	var a *app
	var s *session
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		s = a.makeSession(sessionMeta{ID: "native-browser", Cwd: project, Title: "Browser fixture"}, localTarget)
		a.addWorkspace(project)
		ws := a.workspaceOf(project)
		a.cfg.TrustedProjects = []string{trustKey(ws)}
		a.activeID.Set(s.ID)
		a.activePane.Set(paneBrowser)
		a.browser.open.Set(true)
		a.navigateBrowser(srv.URL + "/")
		return core.View{Style: ui.FillRest, Children: []core.Node{a.browserPane(), a.browserApprovalDialog()}}
	}, nsgotest.Size(1100, 760))
	t.Cleanup(a.closeDiag)
	screen.WaitFor("text:Local browser fixture", 20*time.Second)
	screen.Press("id:browser-share")
	ready := false
	onNativeUI(t, screen, a, func() { ready = a.browserReady(s) })
	if !ready {
		t.Fatal("explicit browser share did not create a lease")
	}
	type evaluated struct {
		raw string
		err error
	}
	evaluate := func(script string) string {
		done := make(chan evaluated, 1)
		a.cx.Post(func() { a.browser.view.Evaluate(script, func(raw string, err error) { done <- evaluated{raw, err} }) })
		var result evaluated
		screen.WaitUntil(10*time.Second, func() bool {
			select {
			case result = <-done:
				return true
			default:
				return false
			}
		})
		if result.err != nil {
			t.Fatal(result.err)
		}
		return result.raw
	}
	var snap *browserSnapshot
	snapshot := func() *browserSnapshot {
		var current browserSnapshot
		if err := json.Unmarshal([]byte(evaluate(browserSnapshotScript(srv.URL+"/"))), &current); err != nil {
			t.Fatal(err)
		}
		current.ID = "native-" + newSessionID()
		onNativeUI(t, screen, a, func() { a.browser.last = &current })
		return &current
	}
	roleIndex := func(snap *browserSnapshot, role string) int {
		for i, target := range snap.Targets {
			if target.Role == role {
				return i
			}
		}
		t.Fatalf("no %s in snapshot: %+v", role, snap.Targets)
		return -1
	}
	// approve drives one action up to its dialog, presses Allow once and waits
	// for the action's own answer.
	approve := func(action func() error) error {
		result := make(chan error, 1)
		go func() { result <- action() }()
		screen.WaitFor("id:browser-approve", 10*time.Second)
		screen.Press("id:browser-approve")
		var actionErr error
		screen.WaitUntil(10*time.Second, func() bool {
			select {
			case actionErr = <-result:
				return true
			default:
				return false
			}
		})
		return actionErr
	}

	snap = snapshot()
	if len(snap.Targets) != 3 || snap.Targets[0].Label != "Run" || snap.Targets[1].Role != "textbox" || snap.Targets[2].Role != "combobox" {
		t.Fatalf("native snapshot=%+v", snap)
	}
	blocked := &browserApproval{snapshot: snap, target: snap.Targets[0], kind: "click"}
	evaluate(`document.getElementById("cover").style.display = "block"`)
	if raw := evaluate(browserPointScript(blocked)); raw != "null" {
		t.Fatalf("covered control still received a native click point: %s", raw)
	}
	if raw := evaluate(browserClickScript(blocked)); raw != "false" {
		t.Fatalf("covered control still received a scripted click: %s", raw)
	}
	evaluate(`document.getElementById("cover").style.display = "none"`)
	// Revoke after evaluation has been queued but before its asynchronous
	// result can produce native input.
	denied := make(chan error, 1)
	onNativeUI(t, screen, a, func() {
		a.browserClick(blocked, a.browserActionGuard(t.Context(), s, blocked), func(err error) { denied <- err })
		a.revokeBrowser()
	})
	var deniedErr error
	screen.WaitUntil(10*time.Second, func() bool {
		select {
		case deniedErr = <-denied:
			return true
		default:
			return false
		}
	})
	if !errors.Is(deniedErr, errBrowserLease) || evaluate(`document.querySelector("button").textContent`) != `"Run"` {
		t.Fatalf("revoked click reached the page: %v", deniedErr)
	}
	screen.Press("id:browser-share")
	snap = snapshot()
	blocked = &browserApproval{snapshot: snap, target: snap.Targets[roleIndex(snap, "textbox")], kind: "type", action: browserAction{Text: "canceled"}}
	ctx, cancel := context.WithCancel(t.Context())
	onNativeUI(t, screen, a, func() {
		a.browserType(blocked, a.browserActionGuard(ctx, s, blocked), func(err error) { denied <- err })
		cancel()
	})
	screen.WaitUntil(10*time.Second, func() bool {
		select {
		case deniedErr = <-denied:
			return true
		default:
			return false
		}
	})
	if !errors.Is(deniedErr, errBrowserLease) || evaluate(`document.querySelector("input").value`) != `""` {
		t.Fatalf("canceled typing reached the page: %v", deniedErr)
	}
	snap = snapshot()
	// The click's approval is shown first, and the page must not change until
	// its button is pressed.
	clicked := make(chan error, 1)
	go func() { clicked <- a.browserAct(t.Context(), s, "click", browserAction{Snapshot: snap.ID, Index: 0}) }()
	screen.WaitFor("id:browser-approve", 10*time.Second)
	shot(screen, "supplement/browser-approval")
	if raw := evaluate(`document.querySelector('button').textContent`); raw != `"Run"` {
		t.Fatalf("page changed before approval: %s", raw)
	}
	screen.Press("id:browser-approve")
	var actionErr error
	screen.WaitUntil(10*time.Second, func() bool {
		select {
		case actionErr = <-clicked:
			return true
		default:
			return false
		}
	})
	if actionErr != nil {
		t.Fatal(actionErr)
	}
	if raw := evaluate(`document.querySelector('button').textContent`); raw != `"Done"` {
		t.Fatalf("approved click did not reach native page: %s", raw)
	}

	snap = snapshot()
	if err := approve(func() error {
		return a.browserAct(t.Context(), s, "type", browserAction{Snapshot: snap.ID, Index: roleIndex(snap, "textbox"), Text: "Ada"})
	}); err != nil {
		t.Fatal(err)
	}
	if raw := evaluate(`document.querySelector("input").value`); raw != `"Ada"` {
		t.Fatalf("approved typing did not reach native page: %s", raw)
	}

	snap = snapshot()
	if err := approve(func() error {
		return a.browserAct(t.Context(), s, "select", browserAction{Snapshot: snap.ID, Index: roleIndex(snap, "combobox"), Value: "b"})
	}); err != nil {
		t.Fatal(err)
	}
	if raw := evaluate(`document.querySelector("select").value`); raw != `"b"` {
		t.Fatalf("approved select did not reach native page: %s", raw)
	}

	snap = snapshot()
	position, err := a.browserScroll(t.Context(), s, browserScrollRequest{Snapshot: snap.ID, Direction: "down", Amount: 500})
	if err != nil {
		t.Fatal(err)
	}
	if position["after"] <= position["before"] {
		t.Fatalf("browser scroll did not move the page: %+v", position)
	}
	shot(screen, "supplement/browser-complete")
}

func TestNativeSupplementScreens(t *testing.T) {
	if nsgotest.Target() == "" {
		t.Skip("native screenshot fixture")
	}
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node { a = newApp(cx); return a.view() }, nsgotest.Size(1280, 860))
	t.Cleanup(a.closeDiag)
	for _, pane := range []string{paneMemory, paneVideo} {
		onNativeUI(t, screen, a, func() { a.openPane(pane) })
		shot(screen, "supplement/"+pane)
	}
	onNativeUI(t, screen, a, a.openPromptLibrary)
	screen.WaitFor("text:梳理项目结构", 10*time.Second)
	shot(screen, "supplement/prompts")
}

// Native tests run outside the engine's goroutine. Keep fixture mutations
// on the same owner as real event handlers and wait for their publication.
func onNativeUI(t *testing.T, screen *nsgotest.App, a *app, fn func()) {
	t.Helper()
	done := make(chan struct{})
	a.cx.Post(func() { fn(); close(done) })
	screen.WaitUntil(5*time.Second, func() bool {
		select {
		case <-done:
			return true
		default:
			return false
		}
	})
}
