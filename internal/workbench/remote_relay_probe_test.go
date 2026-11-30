//go:build !js && !android && !ios

package workbench

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
	"golang.org/x/net/websocket"
)

type relayProbeGate struct {
	release chan struct{}
	once    sync.Once
}

func (g *relayProbeGate) finish() { g.once.Do(func() { close(g.release) }) }

func relayProbeServer(t *testing.T, fail bool) (string, <-chan *relayProbeGate, *atomic.Int32) {
	t.Helper()
	started := make(chan *relayProbeGate, 8)
	var requests atomic.Int32
	var mu sync.Mutex
	var gates []*relayProbeGate
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		gate := &relayProbeGate{release: make(chan struct{})}
		mu.Lock()
		gates = append(gates, gate)
		mu.Unlock()
		started <- gate
		select {
		case <-gate.release:
		case <-r.Context().Done():
			return
		}
		if fail {
			http.Error(w, "fixture rejection", http.StatusBadGateway)
			return
		}
		(&websocket.Server{Handler: func(ws *websocket.Conn) { var b [1]byte; _, _ = ws.Read(b[:]) }}).ServeHTTP(w, r)
	}))
	t.Cleanup(func() {
		mu.Lock()
		for _, gate := range gates {
			gate.finish()
		}
		mu.Unlock()
		ts.Close()
	})
	return "ws" + strings.TrimPrefix(ts.URL, "http") + "/v1/tunnel", started, &requests
}

func awaitRelayProbe(t *testing.T, started <-chan *relayProbeGate) *relayProbeGate {
	t.Helper()
	select {
	case gate := <-started:
		return gate
	case <-time.After(5 * time.Second):
		t.Fatal("relay probe did not reach the local server")
		return nil
	}
}

func relayProbeFixture(t *testing.T, address string) (*nsgotest.App, *app, *core.Signal[bool]) {
	t.Helper()
	var a *app
	var shown *core.Signal[bool]
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		shown = core.NewSignal(cx, true)
		a = &app{cx: cx, cfg: config{RemoteRelayURL: address}, toaster: ui.NewToaster(cx), settingsRev: core.NewSignal(cx, 0)}
		a.remote = newRemoteHost(a)
		return core.View{Style: ui.FillRest, Children: []core.Node{
			core.Show{When: shown.Get, Then: func(*core.Scope) core.Node { return a.settingsRemote() }},
			ui.Toasts{Toaster: a.toaster},
		}}
	}, nsgotest.Size(1000, 1500))
	return screen, a, shown
}

func TestRelayProbeBusyAndRetry(t *testing.T) {
	for _, fail := range []bool{false, true} {
		t.Run(map[bool]string{false: "success", true: "failure"}[fail], func(t *testing.T) {
			address, started, requests := relayProbeServer(t, fail)
			screen, _, _ := relayProbeFixture(t, address)
			screen.ScrollIntoView("id:remote-relay-test")
			screen.Press("id:remote-relay-test")
			first := awaitRelayProbe(t, started)
			screen.Settle()
			if !screen.Find("id:remote-relay-test").Props.Disabled {
				t.Fatal("pending relay test is not disabled")
			}
			if requests.Load() != 1 {
				t.Fatalf("pending test started %d requests", requests.Load())
			}
			if !fail {
				shot(screen, "ui-audit/relay-probe-busy")
			}
			first.finish()
			result := "中继可用"
			if fail {
				result = "中继不可用"
			}
			screen.WaitFor("text:"+apptext.T(result), 5*time.Second)
			screen.WaitUntil(5*time.Second, func() bool { return !screen.Find("id:remote-relay-test").Props.Disabled })
			screen.Press("id:remote-relay-test")
			awaitRelayProbe(t, started).finish()
			screen.WaitUntil(5*time.Second, func() bool { return !screen.Find("id:remote-relay-test").Props.Disabled })
			if requests.Load() != 2 {
				t.Fatalf("retry sent %d requests, want 2 total", requests.Load())
			}
		})
	}
}

func TestRelayProbeDropsChangedAndClosedPageResults(t *testing.T) {
	for _, change := range []string{"address", "close"} {
		t.Run(change, func(t *testing.T) {
			oldAddress, started, _ := relayProbeServer(t, false)
			newAddress, newer, _ := relayProbeServer(t, true)
			screen, _, shown := relayProbeFixture(t, oldAddress)
			screen.ScrollIntoView("id:remote-relay-test")
			screen.Press("id:remote-relay-test")
			old := awaitRelayProbe(t, started)
			if change == "address" {
				screen.Clear("id:remote-relay-url")
				screen.Type("id:remote-relay-url", newAddress)
			} else {
				screen.Post(func() { shown.Set(false) })
				screen.Settle()
				screen.Post(func() { shown.Set(true) })
				screen.Settle()
				screen.Clear("id:remote-relay-url")
				screen.Type("id:remote-relay-url", newAddress)
			}
			screen.ScrollIntoView("id:remote-relay-test")
			screen.Press("id:remote-relay-test")
			fresh := awaitRelayProbe(t, newer)
			old.finish()
			screen.Settle()
			if screen.Exists("text:" + apptext.T("中继可用")) {
				t.Fatal("obsolete relay success reached the current page")
			}
			if !screen.Find("id:remote-relay-test").Props.Disabled {
				t.Fatal("obsolete completion cleared the current request's busy state")
			}
			fresh.finish()
			screen.WaitFor("text:"+apptext.T("中继不可用"), 5*time.Second)
			if screen.Exists("text:" + apptext.T("中继可用")) {
				t.Fatal("obsolete success appeared after current failure")
			}
		})
	}
}
