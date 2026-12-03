//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestLocalWorkflowEndpointRequiresLocalAuthenticatedCaller(t *testing.T) {
	a, screen, _, _, _ := orchestrationFixture(t)
	host := &remoteHost{app: a, token: "local-workflow-test"}
	for _, tc := range []struct {
		address string
		origin  string
		token   string
		want    int
	}{
		{"192.0.2.1:5000", "", "local-workflow-test", http.StatusForbidden},
		{"127.0.0.1:5000", "https://example.invalid", "local-workflow-test", http.StatusForbidden},
		{"127.0.0.1:5000", "", "", http.StatusUnauthorized},
		{"127.0.0.1:5000", "", "local-workflow-test", http.StatusNotFound},
	} {
		body, _ := json.Marshal(map[string]string{"action": "status", "id": "missing"})
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18789/api/local/workflows", bytes.NewReader(body))
		req.RemoteAddr = tc.address
		if tc.origin != "" {
			req.Header.Set("Origin", tc.origin)
		}
		if tc.token != "" {
			req.Header.Set("Authorization", "Bearer "+tc.token)
		}
		w := httptest.NewRecorder()
		done := make(chan struct{})
		go func() {
			host.handler().ServeHTTP(w, req)
			close(done)
		}()
		screen.WaitUntil(5*time.Second, func() bool {
			select {
			case <-done:
				return true
			default:
				return false
			}
		})
		if w.Code != tc.want {
			t.Fatalf("address=%s origin=%q: status=%d, want %d (%s)", tc.address, tc.origin, w.Code, tc.want, w.Body.String())
		}
	}
}
