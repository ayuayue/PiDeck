package transport

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"pideck/mobile/internal/app"
	"pideck/mobile/internal/client"
)

func TestMessagesAttachesToolRows(t *testing.T) {
	const fixture = `[
		{"id":"u1","role":"user","text":"查一下"},
		{"id":"a1","role":"assistant","text":"先读文件","thinking":"需要看实现","timestamp":1},
		{"id":"t1","role":"tool","text":"read_file","meta":{"toolName":"read_file","status":"ok","args":{"path":"a.go","line":3},"fullText":"package a"}},
		{"id":"a2","role":"assistant","text":"读完了","stopReason":"stop"}
	]`
	var objects []client.Object
	if err := json.Unmarshal([]byte(fixture), &objects); err != nil {
		t.Fatal(err)
	}
	msgs, err := projectMessages(objects)
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 3 {
		t.Fatalf("tool rows must merge into the turn, got %d messages", len(msgs))
	}
	if len(msgs[1].Tools) != 1 {
		t.Fatalf("assistant turn should carry the tool row, got %+v", msgs[1])
	}
	tool := msgs[1].Tools[0]
	if tool.Name != "read_file" || tool.Output != "package a" || tool.Detail != `{"line":3,"path":"a.go"}` {
		t.Fatalf("tool meta not parsed: %+v", tool)
	}
	if msgs[1].Thinking != "需要看实现" {
		t.Fatalf("thinking not parsed: %q", msgs[1].Thinking)
	}
}

func TestUpdateSessionSendsOnlyGivenFields(t *testing.T) {
	var body map[string]any
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/sessions/s1/update" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer test-token" {
			t.Errorf("missing bearer token")
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = previous }()

	c := New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"})
	title := "新名字"
	if err := c.UpdateSession(context.Background(), "s1", app.SessionPatch{Title: &title}); err != nil {
		t.Fatal(err)
	}
	if body["title"] != "新名字" {
		t.Fatalf("title patch not sent: %+v", body)
	}
	if _, ok := body["archived"]; ok {
		t.Fatalf("archive is not a session patch field: %+v", body)
	}
}

func TestArchiveRestoreAndListRoutes(t *testing.T) {
	var paths []string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.Method+" "+r.URL.Path)
		switch r.URL.Path {
		case "/api/sessions/s1/archive":
			_, _ = w.Write([]byte(`{"ok":true,"leftoverCount":2}`))
		case "/api/sessions/arch-1/restore":
			_, _ = w.Write([]byte(`{"ok":true}`))
		case "/api/sessions/archived":
			_, _ = w.Write([]byte(`{"sessions":[{"archiveId":"arch-1","title":"旧会话","projectId":"p1","backend":"pi","updatedAt":1700000000000}]}`))
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = previous }()

	c := New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"})
	leftover, err := c.ArchiveSession(context.Background(), "s1")
	if err != nil {
		t.Fatal(err)
	}
	if leftover != 2 {
		t.Fatalf("leftoverCount = %d, want 2", leftover)
	}
	list, err := c.Archived(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].ArchiveID != "arch-1" || list[0].Title != "旧会话" || list[0].Backend != "pi" {
		t.Fatalf("archived list not parsed: %+v", list)
	}
	if err := c.RestoreArchived(context.Background(), "arch-1"); err != nil {
		t.Fatal(err)
	}
	want := []string{"POST /api/sessions/s1/archive", "GET /api/sessions/archived", "POST /api/sessions/arch-1/restore"}
	for i := range want {
		if i >= len(paths) || paths[i] != want[i] {
			t.Fatalf("route %d = %v, want %s", i, paths, want[i])
		}
	}
}

func TestAgentCrudUsesDesktopRoutes(t *testing.T) {
	var paths []string
	var bodies []map[string]any
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.Method+" "+r.URL.Path)
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		bodies = append(bodies, body)
		switch r.URL.Path {
		case "/api/agents":
			_, _ = w.Write([]byte(`{"agent":{"id":"a1","name":"审查","systemPrompt":"检查","backend":"pi","builtin":false}}`))
		case "/api/agents/a1/update":
			_, _ = w.Write([]byte(`{"agent":{"id":"a1","name":"审查 2","systemPrompt":"检查","backend":"dsh","builtin":false}}`))
		case "/api/agents/a1/delete":
			_, _ = w.Write([]byte(`{"deleted":true}`))
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = previous }()

	c := New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"})
	created, err := c.CreateAgent(context.Background(), app.AgentPatch{Name: "审查", SystemPrompt: "检查", Backend: "pi"})
	if err != nil {
		t.Fatal(err)
	}
	if created.ID != "a1" || created.Name != "审查" {
		t.Fatalf("created agent not parsed: %+v", created)
	}
	updated, err := c.UpdateAgent(context.Background(), "a1", app.AgentPatch{Name: "审查 2", Backend: "dsh"})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Backend != "dsh" {
		t.Fatalf("updated agent not parsed: %+v", updated)
	}
	if err := c.DeleteAgent(context.Background(), "a1"); err != nil {
		t.Fatal(err)
	}
	if len(paths) != 3 || paths[0] != "POST /api/agents" || paths[1] != "POST /api/agents/a1/update" || paths[2] != "POST /api/agents/a1/delete" {
		t.Fatalf("agent routes = %v", paths)
	}
	if _, ok := bodies[0]["name"]; !ok {
		t.Fatalf("create body missing name: %+v", bodies[0])
	}
	if _, ok := bodies[1]["systemPrompt"]; ok {
		t.Fatalf("empty update fields must be omitted: %+v", bodies[1])
	}
	if bodies[1]["backend"] != "dsh" {
		t.Fatalf("update backend not sent: %+v", bodies[1])
	}
}

func TestRespondMapsBothApprovalSentinels(t *testing.T) {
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

	c := New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"})
	ap := app.Approval{SessionID: "s1", RequestID: "r1", AgentID: "a1", Method: "confirm"}
	for _, value := range []string{app.ApprovalAllow, app.ApprovalDeny} {
		if err := c.Respond(context.Background(), "s1", ap, value); err != nil {
			t.Fatal(err)
		}
	}
	if len(bodies) != 2 {
		t.Fatalf("want 2 responses, got %d", len(bodies))
	}
	if bodies[0]["response"].(map[string]any)["confirmed"] != true {
		t.Fatalf("allow must send confirmed=true: %+v", bodies[0])
	}
	if bodies[1]["response"].(map[string]any)["confirmed"] != false {
		t.Fatalf("deny must send confirmed=false: %+v", bodies[1])
	}
}

func TestSetModelActivatesColdSessionAndUsesRealTarget(t *testing.T) {
	var paths []string
	var target map[string]any
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		switch r.URL.Path {
		case "/api/sessions/s1/runtime/activate":
			_, _ = w.Write([]byte(`{"result":{"sessionId":"s1","agentId":"a9","runtimeGeneration":4,"status":"idle"}}`))
		case "/api/sessions/s1/runtime/model":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			target, _ = body["target"].(map[string]any)
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = previous }()

	c := New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"})
	if err := c.SetModel(context.Background(), app.Target{SessionID: "s1"}, "p", "m", "M"); err != nil {
		t.Fatal(err)
	}
	want := []string{"/api/sessions/s1/runtime/activate", "/api/sessions/s1/runtime/model"}
	if len(paths) != 2 || paths[0] != want[0] || paths[1] != want[1] {
		t.Fatalf("model route order = %v", paths)
	}
	if target["agentId"] != "a9" || target["runtimeGeneration"] != float64(4) {
		t.Fatalf("real target not forwarded: %+v", target)
	}
}

func TestUseAgentUsesBindingRoute(t *testing.T) {
	var body map[string]any
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/agents/a1/use" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(`{"session":{"id":"s-new","projectId":"p1","title":"审查"},"agent":{"id":"a1"}}`))
	}))
	defer server.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = previous }()

	c := New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"})
	session, err := c.UseAgent(context.Background(), "a1", "p1")
	if err != nil {
		t.Fatal(err)
	}
	if session.ID != "s-new" || body["projectId"] != "p1" {
		t.Fatalf("use-agent result/body = %+v %+v", session, body)
	}
}

func TestSendPromptKeepsRequestID(t *testing.T) {
	var body map[string]any
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/chat" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer server.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = previous }()

	c := New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"})
	if err := c.SendPrompt(context.Background(), app.SendInput{Target: app.Target{SessionID: "s1"}, Prompt: "你好", MessageID: "keep-me"}); err != nil {
		t.Fatal(err)
	}
	if body["messageId"] != "keep-me" {
		t.Fatalf("request id was regenerated: %+v", body)
	}
}

func TestEarlierUsesBeforeCursor(t *testing.T) {
	var query string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query = r.URL.RawQuery
		_, _ = w.Write([]byte(`{"messages":[{"id":"u1","role":"user","text":"old"}],"total":45,"nextBefore":5}`))
	}))
	defer server.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = previous }()

	c := New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"})
	page, err := c.Earlier(context.Background(), "s1", 40)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(query, "before=40") || page.Total != 45 || page.NextBefore == nil || *page.NextBefore != 5 {
		t.Fatalf("earlier cursor = %q page=%+v", query, page)
	}
}

func TestWatchReplaysHistoryAfterStreamDisconnect(t *testing.T) {
	var streams atomic.Int32
	messages := make([]map[string]any, 40)
	for i := range messages {
		messages[i] = map[string]any{"id": fmt.Sprintf("m%d", i), "role": "assistant", "text": fmt.Sprintf("reply %d", i)}
	}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/events":
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		case "/api/sessions/s1/stream":
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			io.WriteString(w, "event: connected\ndata: {}\n\n")
			if streams.Add(1) == 1 {
				io.WriteString(w, "event: start\ndata: {\"type\":\"start\"}\n\n")
			}
			w.(http.Flusher).Flush()
			// The first stream dies mid-turn; the client must reconnect and
			// refresh a full tail snapshot without duplicates.
		case "/api/sessions/s1/messages/page":
			payload, _ := json.Marshal(map[string]any{"messages": messages, "total": 45, "nextBefore": 0})
			_, _ = w.Write(payload)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = previous }()

	c := New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"})
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	events := make(chan app.ChatEvent, 32)
	go func() { _ = c.Watch(ctx, "s1", func(e app.ChatEvent) { events <- e }) }()
	histories, starts := 0, 0
	for histories < 2 || starts < 1 {
		select {
		case e := <-events:
			switch e.Kind {
			case "history":
				histories++
				if len(e.Messages) != 40 || e.Total != 45 {
					t.Fatalf("history page = %d/%d", len(e.Messages), e.Total)
				}
			case "start":
				starts++
			}
		case <-ctx.Done():
			t.Fatalf("watch did not replay after disconnect: histories=%d starts=%d", histories, starts)
		}
	}
}

func TestRevokeDevicePostsPairRevoke(t *testing.T) {
	called := false
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/api/pair/revoke" {
			called = true
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
	}))
	defer server.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = previous }()

	c := New(app.Credentials{BaseURL: server.URL, DeviceID: "dev", Token: "test-token", HostName: "host"})
	if err := c.RevokeDevice(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !called {
		t.Fatal("revoke did not reach /api/pair/revoke")
	}
}
