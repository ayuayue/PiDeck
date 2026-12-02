//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"sync"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestTabAgentReloadKeepsSession(t *testing.T) {
	a, screen, active := startSessionLifecycleApp(t)
	calls := make(chan map[string]any, 8)
	started, finish := make(chan struct{}), make(chan struct{})
	finishReload := sync.OnceFunc(func() { close(finish) })
	defer finishReload()
	c := modelOptionsRPCFixture(t, func(cmd map[string]any) (any, error) {
		calls <- cmd
		switch cmd["type"] {
		case "get_state":
			return map[string]any{"isStreaming": false, "isCompacting": false}, nil
		case "get_commands":
			return map[string]any{"commands": []any{
				map[string]any{"name": "reload", "source": "extension", "sourceInfo": map[string]any{"path": "/user/custom.ts"}},
				map[string]any{"name": "reload:2", "source": "extension", "sourceInfo": map[string]any{"path": `C:\data\extensions\pi-deck-runtime.ts`}},
			}}, nil
		case "prompt":
			close(started)
			<-finish
			return map[string]any{"disposition": "handled"}, nil
		}
		t.Errorf("unexpected pi RPC: %v", cmd)
		return nil, nil
	})
	var background *session
	onNativeUI(t, screen, a, func() {
		ws := a.activeWorkspace()
		a.trustProject(ws)
		background = a.blankSession("reload-background", ws, "后台会话")
		background.engine = c
		background.readySig.Set(true)
		background.draft.Set("unsent draft")
		background.turns.Set([]turn{{ID: "saved", Prompt: "saved prompt", Status: chat.Completed}})
		a.addTab(background.ID)
	})
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:tab")) == 2 })
	screen.RightClick("id:tab >> nth=1")
	screen.Press("id:session-agent-menu")
	screen.WaitFor("id:session-reload-resources", 5*time.Second)
	screen.Press("id:session-reload-resources")
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("reloading did not reach the pi command")
	}
	onNativeUI(t, screen, a, func() {
		if !a.composerBlocked(background) || background.canReloadResources() || background.canReloadSession() {
			t.Error("a conflicting action was enabled during reload")
		}
		if got := a.composerProgressLabel(background); got != apptext.T("重载") {
			t.Errorf("background session progress = %q, want reload", got)
		}
		if got := a.composerProgressLabel(active); got != "" {
			t.Errorf("background reload appeared on the active session: %q", got)
		}
		a.sendDraft(background, "")
	})
	finishReload()
	screen.WaitFor("text:重载完成", 5*time.Second)

	for _, want := range []string{"get_state", "get_commands", "prompt"} {
		select {
		case got := <-calls:
			if got["type"] != want || (want == "prompt" && got["message"] != "/reload:2") {
				t.Fatalf("pi RPC = %v, want %s for the bundled reload command", got, want)
			}
		default:
			t.Fatalf("missing pi RPC %s", want)
		}
	}
	if turns := background.turns.GetUntracked(); len(turns) != 1 || turns[0].ID != "saved" || turns[0].Status != chat.Completed {
		t.Fatalf("reload changed the transcript: %+v", turns)
	}
	if background.engine != c || background.draft.GetUntracked() != "unsent draft" ||
		background.status.GetUntracked() != statusIdle || a.activeID.GetUntracked() != active.ID {
		t.Fatal("reload changed the process, draft, idle state, or active tab")
	}
}

func TestPiResourceReloadRejectsBusyOrUnavailable(t *testing.T) {
	for _, tt := range []struct {
		name         string
		compacting   bool
		runtimePath  string
		commandError string
		disposition  string
		wantError    string
	}{
		{name: "busy", compacting: true, wantError: apptext.T("先等这一轮结束")},
		{name: "different extension", runtimePath: "/extensions/custom.ts", wantError: apptext.T("pi 运行时扩展未提供 /reload。")},
		{name: "handler failed", runtimePath: "/extensions/" + piRuntimeExtensionName, commandError: "could not load resources", disposition: "handled", wantError: "could not load resources"},
		{name: "not handled", runtimePath: "/extensions/" + piRuntimeExtensionName, disposition: "queued", wantError: apptext.T("pi 未执行重载命令。")},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var c *piClient
			c = modelOptionsRPCFixture(t, func(cmd map[string]any) (any, error) {
				switch cmd["type"] {
				case "get_state":
					return map[string]any{"isCompacting": tt.compacting}, nil
				case "get_commands":
					if tt.compacting {
						t.Error("queried commands while pi was compacting")
					}
					return map[string]any{"commands": []any{map[string]any{
						"name": "reload", "source": "extension", "sourceInfo": map[string]any{"path": tt.runtimePath},
					}}}, nil
				case "prompt":
					if tt.disposition == "" {
						t.Errorf("sent a prompt when reload was unavailable: %v", cmd)
					}
					if tt.commandError != "" {
						line, _ := json.Marshal(map[string]string{
							"type": "extension_error", "extensionPath": "command:reload", "event": "command", "error": tt.commandError,
						})
						c.dispatch(line)
					}
					return map[string]any{"disposition": tt.disposition}, nil
				default:
					t.Errorf("unexpected pi RPC: %v", cmd)
					return nil, nil
				}
			})
			if err := c.reloadResources(); err == nil || err.Error() != tt.wantError {
				t.Fatalf("reload error = %v, want %q", err, tt.wantError)
			}
		})
	}
}

func TestSessionMenuOpensFeishuSettings(t *testing.T) {
	a, screen, _ := startSessionLifecycleApp(t)
	screen.Press("id:session-actions")
	screen.WaitFor("id:session-wechat-menu", 5*time.Second)
	screen.WaitFor("id:session-feishu-settings", 5*time.Second)
	screen.Press("id:session-feishu-settings")
	screen.WaitUntil(5*time.Second, func() bool {
		return a.activePane.GetUntracked() == paneSettings && a.settingsTab.GetUntracked() == "integrations"
	})
}
