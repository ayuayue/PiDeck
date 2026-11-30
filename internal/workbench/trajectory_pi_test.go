//go:build !js && !android && !ios

package workbench

// Checks the trajectory extension pi loads from the app: it records the
// system prompt in a session entry both hosts can read back.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestPiSystemTrajectoryExtension(t *testing.T) {
	if os.Getenv("PIDECK_V2_TEST_PI_TOOLS") == "" {
		t.Skip("set PIDECK_V2_TEST_PI_TOOLS to run pi 1.5 against the loopback model fixture")
	}
	requirePi(t)
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	piDir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", piDir)
	t.Setenv("PI_CODING_AGENT_DIR", piDir)
	t.Setenv("PI_OFFLINE", "1")
	t.Setenv("PI_TELEMETRY", "0")
	requests := make(chan string, 4)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body json.RawMessage
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil || r.URL.Path != "/v1/chat/completions" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		select {
		case requests <- string(body):
		default:
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"id\":\"probe\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"fixture-1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"fixture response\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer model.Close()
	models := fmt.Sprintf(`{"providers":{"fixture":{"api":"openai-completions","apiKey":"fixture-key","baseUrl":%q,"models":[{"id":"fixture-1","contextWindow":32000,"maxTokens":1024}]}}}`, model.URL+"/v1")
	if err := os.WriteFile(filepath.Join(piDir, "models.json"), []byte(models), 0o600); err != nil {
		t.Fatal(err)
	}
	project := t.TempDir()
	if err := os.WriteFile(filepath.Join(project, "AGENTS.md"), []byte("trajectory-fixture-marker"), 0o600); err != nil {
		t.Fatal(err)
	}
	var a *app
	var s *session
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		a.addWorkspace(project)
		ws := a.workspaceOf(project)
		a.trustProject(ws)
		s = a.blankSession(newSessionID(), ws, "Fixture")
		return core.View{}
	})
	c, err := startPi(localTarget, "", project, a.st.sessions, s.ID, "", nil, nil, nil, piLocalTools{
		extension: a.localToolsExtension,
		env:       []string{"PIDECK_V2_TRACE=1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer c.stop()
	done := make(chan error, 1)
	var state struct {
		SessionFile string `json:"sessionFile"`
	}
	started := time.Now()
	go func() {
		if err := c.call(map[string]any{"type": "set_model", "provider": "fixture", "modelId": "fixture-1"}, nil, 20*time.Second); err != nil {
			done <- err
			return
		}
		if err := c.call(map[string]any{"type": "prompt", "message": "fixture question"}, nil, 20*time.Second); err != nil {
			done <- err
			return
		}
		done <- c.call(map[string]any{"type": "get_state"}, &state, 20*time.Second)
	}()
	app.WaitUntil(25*time.Second, func() bool { return len(done) > 0 })
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	app.WaitUntil(10*time.Second, func() bool { return len(requests) > 0 })
	request := <-requests
	if !strings.Contains(request, "trajectory-fixture-marker") {
		t.Fatal("pi did not include project instructions in the model request")
	}
	if strings.Contains(request, "memory_search") || strings.Contains(request, "session_search") {
		t.Fatal("the removed memory tools are still offered to the model")
	}
	var recorded []string
	app.WaitUntil(10*time.Second, func() bool {
		recorded, _ = readTrajectory(state.SessionFile, "", started)
		return len(recorded) > 0
	})
	if !strings.Contains(recorded[0], "trajectory-fixture-marker") {
		t.Fatal("stored prompt omitted the project instructions transmitted by pi")
	}
}
