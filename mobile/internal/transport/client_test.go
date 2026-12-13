package transport

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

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
		case "/api/sessions/s1/archive", "/api/sessions/arch-1/restore":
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
	if err := c.ArchiveSession(context.Background(), "s1"); err != nil {
		t.Fatal(err)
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
