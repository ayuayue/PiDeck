package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"

	"pideck/mobile/internal/app"
	"pideck/mobile/internal/model"
	"pideck/mobile/internal/transport"
)

func TestMain(m *testing.M) { nsgotest.Main(m) }

// TestApprovalButtonsReachHTTP presses the real fallback buttons rendered by
// approvalCard and asserts the two wire values at the HTTP boundary.
func TestApprovalButtonsReachHTTP(t *testing.T) {
	if app.ApprovalAllow != "__yes__" || app.ApprovalDeny != "__no__" {
		t.Fatalf("approval sentinels changed: allow=%q deny=%q", app.ApprovalAllow, app.ApprovalDeny)
	}
	var bodies []map[string]any
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/ui-response" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		bodies = append(bodies, body)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = previous }()

	ap := app.Approval{SessionID: "s1", RequestID: "r1", AgentID: "a1", Method: "confirm", Title: "允许读取？"}
	testApp := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a := &mobileApp{
			cx:      cx,
			toasts:  ui.NewToaster(cx),
			busy:    core.NewSignal(cx, ""),
			health:  core.NewSignalFunc(cx, model.Health{}, nil),
			revoked: core.NewSignal(cx, false),
			ctx:     context.Background(),
			svc:     transport.New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"}),
		}
		return a.approvalCard(cx, ap)
	}, nsgotest.Size(390, 640))

	for i, label := range []string{"允许", "拒绝"} {
		testApp.Press("text:" + label)
		want := i == 0
		deadline := time.Now().Add(2 * time.Second)
		for len(bodies) <= i && time.Now().Before(deadline) {
			testApp.Settle()
			time.Sleep(10 * time.Millisecond)
		}
		if len(bodies) <= i {
			t.Fatalf("button %q did not reach HTTP", label)
		}
		response, _ := bodies[i]["response"].(map[string]any)
		if response["confirmed"] != want {
			t.Fatalf("button %q confirmed = %v, want %v (%+v)", label, response["confirmed"], want, bodies[i])
		}
		if bodies[i]["requestId"] != "r1" {
			t.Fatalf("button %q request id lost: %+v", label, bodies[i])
		}
	}
}
