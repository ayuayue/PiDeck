//go:build !js && !android && !ios

package workbench

// Checks the loopback listener the browser tools ride on: it refuses a
// request without its token and stops serving when the process is gone.

import (
	"net/http"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestStartPrivateToolsBoundary(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *app
	var s *session
	nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		project := t.TempDir()
		a.addWorkspace(project)
		ws := a.workspaceOf(project)
		a.trustProject(ws)
		s = a.blankSession(newSessionID(), ws, "Tools")
		return core.View{}
	})
	t.Cleanup(a.closeDiag)
	server := mcp.NewServer(&mcp.Implementation{Name: "private-tools-test", Version: "1"}, nil)
	url, token, stop, err := a.startPrivateTools(s, server, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if token == "" {
		t.Fatal("listener minted no token")
	}
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Get(url)
	if err != nil {
		t.Fatalf("request without a token: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("request without a token = HTTP %d, want 403", resp.StatusCode)
	}
	stop()
	if resp, err := (&http.Client{Timeout: time.Second}).Get(url); err == nil {
		resp.Body.Close()
		t.Fatalf("endpoint survived close: HTTP %d", resp.StatusCode)
	}
}
