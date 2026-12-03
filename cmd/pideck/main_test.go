package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWorkflowCLI(t *testing.T) {
	t.Setenv("PIDECK_TOKEN", "test-token")
	requests := make(chan map[string]json.RawMessage, 3)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/local/workflows" || r.Header.Get("Authorization") != "Bearer test-token" {
			t.Errorf("wrong request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		var body map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		requests <- body
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"run":{"id":"run-1"}}`)
	}))
	defer server.Close()
	t.Setenv("PIDECK_ADDR", strings.TrimPrefix(server.URL, "http://"))
	for _, action := range []string{"start", "status", "cancel"} {
		args := []string{"workflow", action}
		if action != "start" {
			args = append(args, "--id", "run-1")
		}
		var out strings.Builder
		if err := run(args, strings.NewReader(`{"requestId":"request-1"}`), &out); err != nil {
			t.Fatal(err)
		}
		body := <-requests
		if string(body["action"]) != `"`+action+`"` || !strings.Contains(out.String(), "run-1") {
			t.Fatalf("request body %v, response %q", body, out.String())
		}
	}
	if err := run([]string{"workflow", "status", "--addr", "192.0.2.1:80", "--id", "run-1"}, nil, io.Discard); err == nil {
		t.Fatal("accepted a non-loopback endpoint")
	}
}
