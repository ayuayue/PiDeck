//go:build !js && !android && !ios

package mobilehost

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"example.com/pideck/internal/remotewire"
)

var testToken = strings.Repeat("t", 40)

func TestMain(m *testing.M) {
	if os.Getenv("PIDECK_MOBILE_HELPER") == "1" {
		fakePi()
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func fakePi() {
	var path, id string
	for i, arg := range os.Args {
		if i+1 < len(os.Args) {
			if arg == "--session" {
				path = os.Args[i+1]
			}
			if arg == "--session-id" {
				id = os.Args[i+1]
			}
		}
	}
	if path != "" && id != "" {
		fmt.Fprintln(os.Stderr, "--session-id cannot be combined with --session")
		os.Exit(2)
	}
	if path != "" {
		file, err := os.Open(path)
		if err != nil {
			panic(err)
		}
		var header struct {
			ID string `json:"id"`
		}
		err = json.NewDecoder(file).Decode(&header)
		_ = file.Close()
		if err != nil || !validID(header.ID) {
			panic("missing valid pi session header")
		}
		id = header.ID
	}
	cwd, _ := os.Getwd()
	parent := ""
	n := 0
	encoder := json.NewEncoder(os.Stdout)
	send := func(value any) { _ = encoder.Encode(value) }
	appendEntry := func(value any) {
		file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		if err != nil {
			panic(err)
		}
		_ = json.NewEncoder(file).Encode(value)
		_ = file.Close()
	}
	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		var record map[string]any
		if json.Unmarshal(scanner.Bytes(), &record) != nil {
			continue
		}
		kind, _ := record["type"].(string)
		if kind == "extension_ui_response" {
			continue
		}
		data := any(map[string]any{})
		success := true
		switch kind {
		case "get_state":
			data = map[string]any{"sessionId": id, "thinkingLevel": "off", "model": map[string]string{"id": "fake", "provider": "fixture"}}
		case "get_available_models":
			data = map[string]any{"models": []map[string]string{{"id": "fake", "provider": "fixture", "name": "Fixture"}}}
		case "get_available_thinking_levels":
			data = map[string]any{"levels": []string{"off"}}
		case "get_commands":
			data = map[string]any{"commands": []any{}}
		case "prompt":
			if record["message"] == "reject" {
				success = false
				break
			}
			if _, err := os.Stat(path); os.IsNotExist(err) {
				appendEntry(map[string]any{"type": "session", "id": id, "version": 3, "cwd": cwd})
			}
			send(map[string]any{"type": "agent_start"})
			n++
			entryID := fmt.Sprint(n)
			appendEntry(map[string]any{"type": "message", "id": entryID, "parentId": parent, "message": map[string]any{"role": "user", "content": record["message"]}})
			parent = entryID
			if record["message"] != "wait" {
				n++
				entryID = fmt.Sprint(n)
				message := map[string]any{"role": "assistant", "content": []map[string]string{{"type": "text", "text": "local result\u2028kept"}}}
				send(map[string]any{"type": "message_update", "message": message})
				appendEntry(map[string]any{"type": "message", "id": entryID, "parentId": parent, "message": message})
				parent = entryID
				send(map[string]any{"type": "message_end", "message": message})
				send(map[string]any{"type": "agent_settled"})
			}
			data = map[string]string{"disposition": "started"}
		case "abort":
			send(map[string]any{"type": "agent_settled"})
		case "set_session_name":
			n++
			entryID := fmt.Sprint(n)
			appendEntry(map[string]any{"type": "session_info", "id": entryID, "parentId": parent, "name": record["name"]})
			parent = entryID
		case "set_model", "set_thinking_level":
		default:
			success = false
		}
		send(map[string]any{"type": "response", "id": record["id"], "command": kind, "success": success, "data": data, "error": "fixture rejected command"})
	}
}

func newTestHost(t *testing.T) (*Host, *httptest.Server) {
	t.Helper()
	t.Setenv("PIDECK_MOBILE_HELPER", "1")
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	h, err := New(context.Background(), Config{DataDir: filepath.Join(root, "data"), Workspace: filepath.Join(root, "workspace"), Token: testToken, Pi: executable})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(h.Handler())
	t.Cleanup(func() {
		server.Close()
		if err := h.Close(); err != nil {
			t.Error(err)
		}
	})
	return h, server
}

func request(t *testing.T, server *httptest.Server, method, path string, body any, out any) int {
	t.Helper()
	var data []byte
	var err error
	if body != nil {
		data, err = json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	req, err := http.NewRequest(method, server.URL+path, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+testToken)
	response, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if out != nil {
		if err = json.NewDecoder(response.Body).Decode(out); err != nil {
			t.Fatal(err)
		}
	}
	return response.StatusCode
}

func createTestSession(t *testing.T, server *httptest.Server) string {
	t.Helper()
	var out struct {
		ID string `json:"id"`
	}
	if status := request(t, server, "POST", "/api/sessions", map[string]string{}, &out); status != 201 || !validID(out.ID) {
		t.Fatalf("create = %d, %+v", status, out)
	}
	return out.ID
}

func TestLocalRuntimeRejectsUntrustedAccess(t *testing.T) {
	h, _ := newTestHost(t)
	for _, test := range []struct {
		name, token, origin, host string
		status                    int
	}{
		{"missing token", "", "", "127.0.0.1:18789", 401},
		{"wrong token", "wrong", "", "127.0.0.1:18789", 401},
		{"browser", testToken, "https://example.com", "127.0.0.1:18789", 403},
		{"rebound host", testToken, "", "attacker.example:18789", 403},
		{"native", testToken, "", "127.0.0.1:18789", 200},
	} {
		t.Run(test.name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "http://127.0.0.1:18789/api/ping", nil)
			req.Host = test.host
			req.Header.Set("Authorization", "Bearer "+test.token)
			req.Header.Set("Origin", test.origin)
			rec := httptest.NewRecorder()
			h.Handler().ServeHTTP(rec, req)
			if rec.Code != test.status {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestLocalRuntimePiRoundTripAndResume(t *testing.T) {
	h, server := newTestHost(t)
	id := createTestSession(t, server)
	var options remotewire.Options
	if status := request(t, server, "GET", "/api/session/"+id+"/options", nil, &options); status != 200 || options.Model != "fake" {
		t.Fatalf("options = %d %+v", status, options)
	}
	if status := request(t, server, "POST", "/api/sessions/"+id+"/prompt", map[string]string{"text": "hello"}, nil); status != 200 {
		t.Fatalf("prompt status %d", status)
	}
	var transcript remotewire.Transcript
	if status := request(t, server, "GET", "/api/session/"+id, nil, &transcript); status != 200 {
		t.Fatalf("transcript status %d", status)
	}
	if len(transcript.Messages) != 2 || transcript.Messages[1].Text != "local result\u2028kept" || transcript.Running {
		t.Fatalf("transcript = %+v", transcript)
	}
	if status := request(t, server, "POST", "/api/sessions/"+id+"/rename", map[string]string{"title": "saved locally"}, nil); status != 200 {
		t.Fatalf("rename %d", status)
	}
	if err := h.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(context.Background(), h.cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	resumed, err := reopened.find(id)
	if err != nil {
		t.Fatal(err)
	}
	if err = resumed.refresh(); err != nil {
		t.Fatal(err)
	}
	got := resumed.transcript(0)
	if got.Title != "saved locally" || len(got.Messages) != 2 {
		t.Fatalf("resumed %+v", got)
	}
}

func TestLocalRuntimePropagatesPiFailureAndAbort(t *testing.T) {
	_, server := newTestHost(t)
	id := createTestSession(t, server)
	var failure map[string]string
	if status := request(t, server, "POST", "/api/sessions/"+id+"/prompt", map[string]string{"text": "reject"}, &failure); status != 502 || !strings.Contains(failure["error"], "fixture rejected") {
		t.Fatalf("failure = %d %+v", status, failure)
	}
	if status := request(t, server, "POST", "/api/sessions/"+id+"/prompt", map[string]string{"text": "wait"}, nil); status != 200 {
		t.Fatalf("prompt = %d", status)
	}
	var transcript remotewire.Transcript
	request(t, server, "GET", "/api/session/"+id, nil, &transcript)
	if !transcript.Running {
		t.Fatal("pi agent_start did not set running")
	}
	if status := request(t, server, "POST", "/api/sessions/"+id+"/stop", map[string]any{}, nil); status != 200 {
		t.Fatalf("stop = %d", status)
	}
	request(t, server, "GET", "/api/session/"+id, nil, &transcript)
	if transcript.Running {
		t.Fatal("pi agent_settled did not clear running")
	}
}

func TestLocalRuntimeFilesKeepRevisionsAndWorkspaceBoundary(t *testing.T) {
	h, server := newTestHost(t)
	if err := os.WriteFile(filepath.Join(h.cfg.Workspace, "hello.txt"), []byte("before"), 0600); err != nil {
		t.Fatal(err)
	}
	var file remotewire.FileText
	if status := request(t, server, "GET", "/api/file?path=hello.txt", nil, &file); status != 200 {
		t.Fatalf("read %d", status)
	}
	write := remotewire.FileWrite{Path: file.Path, Revision: file.Revision, Text: "after"}
	if status := request(t, server, "POST", "/api/file", write, &file); status != 200 || file.Text != "after" {
		t.Fatalf("write = %d %+v", status, file)
	}
	if status := request(t, server, "POST", "/api/file", write, nil); status != 409 {
		t.Fatalf("stale revision = %d", status)
	}
	for _, path := range []string{"../data/agent/auth.json", "/etc/passwd", "."} {
		if status := request(t, server, "GET", "/api/file?path="+path, nil, nil); status != 400 {
			t.Fatalf("escape %q = %d", path, status)
		}
	}
	if err := os.Symlink(filepath.Dir(h.cfg.Workspace), filepath.Join(h.cfg.Workspace, "escape")); err == nil {
		if status := request(t, server, "GET", "/api/file?path=escape/data/agent/auth.json", nil, nil); status != 400 {
			t.Fatalf("symlink escape=%d", status)
		}
	}
}
