package client

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

type agentSheetRequest struct {
	project string
	agent   string
	reply   chan sessionReadReply
}

// Only session creation waits for a reply; the session reads after success
// remain local and immediate. No desktop process or real agent is involved.
func newAgentSheetTest(t *testing.T) (*nsgotest.App, *mobileApp, <-chan agentSheetRequest, *atomic.Int32) {
	t.Helper()
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	requests := make(chan agentSheetRequest, 4)
	stop := make(chan struct{})
	var creates atomic.Int32
	agents := []remotewire.Agent{
		{ID: "review", Name: "代码审查", Description: "保留这份审查上下文"},
		{ID: "plan", Name: "计划", Description: "先制定计划"},
	}
	snapshot := remotewire.Snapshot{Projects: []remotewire.Project{{Path: "/first"}, {Path: "/selected"}}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api/sessions" && r.Method == http.MethodPost:
			creates.Add(1)
			var body struct {
				Project string `json:"project"`
				Agent   string `json:"agent"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			request := agentSheetRequest{project: body.Project, agent: body.Agent, reply: make(chan sessionReadReply, 1)}
			select {
			case requests <- request:
			case <-stop:
				return
			}
			select {
			case reply := <-request.reply:
				w.WriteHeader(reply.status)
				_ = json.NewEncoder(w).Encode(reply.body)
			case <-r.Context().Done():
			case <-stop:
			}
		case r.URL.Path == "/api/agents":
			_ = json.NewEncoder(w).Encode(remotewire.Agents{Agents: agents})
		case r.URL.Path == "/api/state":
			_ = json.NewEncoder(w).Encode(snapshot)
		case strings.HasSuffix(r.URL.Path, "/options"):
			_ = json.NewEncoder(w).Encode(remotewire.Options{})
		case strings.HasPrefix(r.URL.Path, "/api/session/"):
			_ = json.NewEncoder(w).Encode(remotewire.Transcript{ID: "created", Title: "审查会话"})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(func() { close(stop); server.Close() })
	client := &remoteClient{base: server.URL, source: server.URL, token: "fixture", http: server.Client()}
	t.Cleanup(client.close)
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.client = client
		a.state.Set(snapshot)
		a.initProject.Set("/selected")
		a.initDraft.Set("尚未发送的草稿")
		a.agents.Set(agents)
		a.agentsOpen.Set(true)
		return a.agentsSheet()
	}, nsgotest.Size(420, 860))
	app.WaitFor("id:mobile-agent >> nth=0", 5*time.Second)
	return app, a, requests, &creates
}

func nextAgentSheetRequest(t *testing.T, requests <-chan agentSheetRequest) agentSheetRequest {
	t.Helper()
	select {
	case request := <-requests:
		if request.project != "/selected" || request.agent != "review" {
			t.Fatalf("creation lost the selection: project=%q agent=%q", request.project, request.agent)
		}
		return request
	case <-time.After(5 * time.Second):
		t.Fatal("agent creation did not reach the local server")
		return agentSheetRequest{}
	}
}

func TestMobileAgentSheetKeepsPendingCreationVisible(t *testing.T) {
	app, a, requests, creates := newAgentSheetTest(t)
	app.Press("id:mobile-agent >> nth=0")
	request := nextAgentSheetRequest(t, requests)
	if !a.agentsOpen.GetUntracked() || !app.Exists("id:mobile-agents-sheet") || !app.Exists("id:mobile-agents-creating") {
		t.Fatal("pending creation hid its sheet or visible busy state")
	}
	for _, row := range []string{"0", "1"} {
		if app.Enabled("id:mobile-agent >> nth=" + row) {
			t.Fatal("pending creation left an agent row enabled")
		}
	}
	app.Key("escape")
	if !a.agentsOpen.GetUntracked() {
		t.Fatal("Escape dismissed the pending creation")
	}
	app.Post(func() { a.agentsSheet().(ui.Dialog).OnOpenChange(false, base.ReasonBackdropPress) })
	app.Settle()
	if !a.agentsOpen.GetUntracked() {
		t.Fatal("backdrop dismissed the pending creation")
	}
	// Exercise the action itself as well as the disabled row.
	app.Post(func() { a.startAgent(remotewire.Agent{ID: "plan", Name: "计划"}) })
	app.Settle()
	request.reply <- sessionReadReply{status: http.StatusBadRequest, body: map[string]string{"error": "fixture creation failed"}}
	app.WaitFor("text:fixture creation failed", 5*time.Second)
	if creates.Load() != 1 || a.creating.GetUntracked() || a.active.GetUntracked() != "" {
		t.Fatalf("pending action was duplicated or changed the page: requests=%d creating=%v active=%q", creates.Load(), a.creating.GetUntracked(), a.active.GetUntracked())
	}
	if len(app.Query("id:mobile-agent")) != 2 || !app.Enabled("id:mobile-agent >> nth=0") {
		t.Fatal("creation failure removed the retry context or kept it disabled")
	}
	app.Key("escape")
	app.WaitForGone("id:mobile-agents-sheet", 5*time.Second)
}

func TestMobileAgentSheetFailureRetriesSameSelection(t *testing.T) {
	app, a, requests, creates := newAgentSheetTest(t)
	app.Press("id:mobile-agent >> nth=0")
	request := nextAgentSheetRequest(t, requests)
	request.reply <- sessionReadReply{status: http.StatusBadRequest, body: map[string]string{"error": "fixture creation failed"}}
	app.WaitUntil(5*time.Second, func() bool { return a.agentsErr.GetUntracked() != "" })
	if !app.Exists("text:fixture creation failed") || len(app.Query("id:mobile-agent")) != 2 || !app.Exists("text:保留这份审查上下文") {
		t.Fatal("creation failure hid its cause or the agent selection")
	}
	if app.Exists("id:mobile-agents-retry") {
		t.Fatal("creation failure offered a list reload instead of retaining selectable agents")
	}
	app.Press("id:mobile-agent >> nth=0")
	request = nextAgentSheetRequest(t, requests)
	if a.agentsErr.GetUntracked() != "" || !a.creating.GetUntracked() || !app.Exists("id:mobile-agents-creating") {
		t.Fatal("retry did not replace the previous error with a visible busy state")
	}
	if a.initProject.GetUntracked() != "/selected" || a.initDraft.GetUntracked() != "尚未发送的草稿" {
		t.Fatal("agent retry changed the chosen project or draft")
	}
	request.reply <- sessionReadReply{status: http.StatusOK, body: map[string]string{"id": "created", "title": "审查会话"}}
	app.WaitUntil(5*time.Second, func() bool { return a.active.GetUntracked() == "created" })
	app.WaitForGone("id:mobile-agents-sheet", 5*time.Second)
	if creates.Load() != 2 || a.creating.GetUntracked() || a.agentsErr.GetUntracked() != "" {
		t.Fatalf("successful retry did not finish cleanly: requests=%d creating=%v error=%q", creates.Load(), a.creating.GetUntracked(), a.agentsErr.GetUntracked())
	}
}

func TestMobileAgentSheetListFailureCanReload(t *testing.T) {
	app, a, _, creates := newAgentSheetTest(t)
	app.Post(func() {
		a.agents.Set(nil)
		a.agentsErr.Set("fixture list failed")
	})
	app.Settle()
	app.WaitFor("id:mobile-agents-retry", 5*time.Second)
	app.Press("id:mobile-agents-retry")
	app.WaitFor("id:mobile-agent >> nth=0", 5*time.Second)
	if a.agentsErr.GetUntracked() != "" || a.agentsBusy.GetUntracked() || creates.Load() != 0 {
		t.Fatal("list retry did not reload the list independently of session creation")
	}
}

func TestMobileAgentSheetLateReplyPreservesCurrentSheet(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusBadRequest} {
		for _, scenario := range []string{"switch", "revisit", "reconnect"} {
			t.Run(http.StatusText(status)+"/"+scenario, func(t *testing.T) {
				a, posts := newAgentCreationTestApp(t)
				client, reads := newSessionReadServer(t)
				a.client = client
				a.connected.Set(true)
				a.agentsOpen.Set(true)
				a.startAgent(remotewire.Agent{ID: "old", Name: "Old"})
				old := nextSessionRead(t, reads)
				var current pendingSessionRead
				if scenario == "reconnect" {
					a.disconnect()
					a.client = newSessionReadClient(client)
					a.connected.Set(true)
					a.state.Set(remotewire.Snapshot{Projects: []remotewire.Project{{Path: "/project"}}})
					a.agentsOpen.Set(true)
					a.startAgent(remotewire.Agent{ID: "current", Name: "Current"})
					current = nextSessionRead(t, reads)
				} else {
					openSessionForReadTest(t, a, posts, reads, "current")
					if scenario == "revisit" {
						a.closeSession()
					}
				}
				wantID := a.active.GetUntracked()
				a.agentsOpen.Set(true)
				a.agentsErr.Set("current error")
				a.notice.Set("current notice")
				replySessionRead(t, posts, old, status, map[string]string{"id": "old-created", "title": "Old", "error": "old failure"})
				if !a.agentsOpen.GetUntracked() || a.active.GetUntracked() != wantID || a.agentsErr.GetUntracked() != "current error" || a.notice.GetUntracked() != "current notice" {
					t.Fatal("late creation changed the current sheet, page or feedback")
				}
				if scenario == "reconnect" {
					if !a.creating.GetUntracked() {
						t.Fatal("old connection released the current creation")
					}
					replySessionRead(t, posts, current, http.StatusOK, map[string]string{"id": "created", "title": "Current"})
					if a.agentsOpen.GetUntracked() || a.creating.GetUntracked() || a.active.GetUntracked() != "created" {
						t.Fatal("current creation did not close its sheet and open its session")
					}
					finishAgentCreationReads(t, posts, reads, "created")
				}
			})
		}
	}
}
