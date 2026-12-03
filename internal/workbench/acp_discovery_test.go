//go:build !js && !android && !ios

package workbench

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"

	"example.com/pideck/internal/sessionimport"
)

func TestNativeAgentSessionOpensFromProject(t *testing.T) {
	home, project, elsewhere := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	t.Cleanup(closeAllACP)
	cfg, err := json.Marshal(config{Version: configVersion, Theme: "light", SidebarOpen: true,
		Workspaces:      []workspaceCfg{{Path: project, Name: "Test project", Expanded: true}},
		TrustedProjects: []string{trustKey(&workspace{Path: project})}})
	if err != nil {
		t.Fatal(err)
	}
	writeNativeSessionFixture(t, filepath.Join(home, "config.json"), string(cfg))

	agents := []string{"codex", "claude", "codebuddy", "antigravity", "other-agent"}
	presets := acpPresets()
	for i := range presets {
		presets[i].Command = filepath.Join(home, "missing-cli")
	}
	presets = append(presets, acpPreset{ID: "other-agent", Name: "Other Agent"},
		acpPreset{ID: "list-only", Name: "List Only"})
	for i := range presets {
		id := presets[i].ID
		if !slices.Contains(agents, id) && id != "list-only" {
			continue
		}
		presets[i].Command = os.Args[0]
		presets[i].Args = []string{"-test.run=^TestFakeNativeAgentSession$"}
		presets[i].Env = map[string]string{"PIDECK_NATIVE_FIXTURE": id}
	}
	presetData, err := json.Marshal(acpPresetFile{Presets: presets})
	if err != nil {
		t.Fatal(err)
	}
	writeNativeSessionFixture(t, filepath.Join(home, "acp", "fixtures.json"), string(presetData))

	empty := t.TempDir()
	for _, source := range sessionimport.Sources {
		t.Setenv("PIDECK_V2_IMPORT_"+strings.ToUpper(source.Key)+"_DIR", empty)
	}
	for _, id := range []string{"codex", "claude", "codebuddy", "workbuddy"} {
		root := t.TempDir()
		t.Setenv("PIDECK_V2_IMPORT_"+strings.ToUpper(id)+"_DIR", root)
		for _, cwd := range []string{project, elsewhere} {
			sid := id + "-outside"
			if cwd == project {
				sid = id + "-original"
			}
			filename := sid + ".jsonl"
			at := "2026-11-15T01:00:00Z"
			var body string
			switch id {
			case "codex":
				filename = "rollout-" + filename
				body = fmt.Sprintf(`{"type":"session_meta","timestamp":%q,"payload":{"id":%q,"cwd":%q}}
{"type":"response_item","timestamp":%q,"payload":{"type":"message","role":"user","content":[{"type":"input_text","text":%q}]}}`,
					at, sid, filepath.ToSlash(cwd), at, sid)
			case "claude":
				body = fmt.Sprintf(`{"type":"user","sessionId":%q,"cwd":%q,"uuid":"u1","timestamp":%q,"message":{"role":"user","content":%q}}`,
					sid, filepath.ToSlash(cwd), at, sid)
			case "codebuddy", "workbuddy":
				filename = filepath.Join("project", filename)
				body = fmt.Sprintf(`{"type":"message","sessionId":%q,"cwd":%q,"timestamp":%q,"role":"user","content":%q}`,
					sid, filepath.ToSlash(cwd), at, sid)
			}
			writeNativeSessionFixture(t, filepath.Join(root, filename), body+"\n")
			if id == "claude" && cwd == project {
				writeNativeSessionFixture(t, filepath.Join(root, sid, "subagents", "agent-sub.jsonl"),
					strings.ReplaceAll(body, `"content":"claude-original"`, `"content":"subagent-only"`)+"\n")
			}
			if id == "codebuddy" && cwd == project {
				writeNativeSessionFixture(t, filepath.Join(root, "project", "codebuddy-unavailable.jsonl"),
					strings.ReplaceAll(body, sid, "codebuddy-unavailable")+"\n")
			}
		}
	}

	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		return a.view()
	}, nsgotest.Size(1280, 860))
	t.Cleanup(a.closeDiag)
	screen.WaitFor("id:project-native-sessions", 10*time.Second)
	ws := a.workspaceOf(project)

	open := func(presetID, sid string) *session {
		t.Helper()
		screen.Press("id:project-native-sessions")
		screen.WaitFor("id:native-sessions-dialog", 5*time.Second)
		screen.WaitUntil(10*time.Second, func() bool {
			snapshot := a.nativeDiscovery.GetUntracked()
			return snapshot.pending == 0 && len(snapshot.rows) == 8 && len(screen.Query("id:native-session-row")) == 8
		})
		screen.Type("id:native-sessions-search", sid)
		screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:native-session-row")) == 1 })
		screen.Press("id:native-session-row")
		s := a.byID[(nativeAgentSession{PresetID: presetID, SessionID: sid}).appID()]
		if s == nil || s.acpSID != sid || s.acpPreset != presetID || s.backend != "acp" || s.WS != project {
			t.Fatalf("wrong session opened for %s", presetID)
		}
		return s
	}

	for _, id := range agents {
		s := open(id, id+"-original")
		screen.WaitUntil(10*time.Second, func() bool { return len(s.turns.GetUntracked()) == 1 })
		if nativeFileResume(id) && s.hasAgent() {
			t.Fatalf("%s preview started an agent", id)
		}
		if preview := s.turns.GetUntracked()[0].Prompt; preview != id+"-original" {
			t.Fatalf("%s opened the wrong history: %q", id, preview)
		}
		screen.Post(func() { a.submitTurn(s, "next", nil, false) })
		screen.WaitUntil(10*time.Second, func() bool {
			turns := s.turns.GetUntracked()
			return len(turns) == 2 && turns[1].Status == chat.Completed
		})
		turns := s.turns.GetUntracked()
		if turns[0].Prompt != id+"-original" || turns[0].Final != "original answer" ||
			turns[1].Prompt != "next" || turns[1].Final != "same original session" {
			t.Fatalf("incorrect native history and turn for %s: %+v", id, turns)
		}
	}
	unavailable := open("codebuddy", "codebuddy-unavailable")
	screen.WaitUntil(10*time.Second, func() bool { return len(unavailable.turns.GetUntracked()) == 1 })
	screen.Post(func() { a.submitTurn(unavailable, "next", nil, false) })
	screen.WaitUntil(10*time.Second, func() bool { return unavailable.status.Get() == statusFailed })
	if unavailable.acpSID != "codebuddy-unavailable" || !strings.Contains(unavailable.notice.Get(), "missing original") {
		t.Fatalf("failed load changed binding or hid the reason: %q %q", unavailable.acpSID, unavailable.notice.Get())
	}
	reopened := open("codex", "codex-original")
	if len(ws.Sessions.GetUntracked()) != 6 || reopened.acpSID != "codex-original" {
		t.Fatal("reopening duplicated the original conversation")
	}
	acpArchiveWrites.Wait()
	arch, ok := readACPArchiveFile(filepath.Join(a.acpArchiveDir(), archiveName(reopened.ID)))
	if !ok || arch.ACPSessionID != reopened.acpSID || arch.Preset != "codex" || arch.Cwd != project {
		t.Fatalf("archive did not retain the provider binding: %+v", arch)
	}
	screen.Press("id:project-native-sessions")
	screen.WaitFor("id:native-sessions-dialog", 5*time.Second)
	screen.WaitUntil(10*time.Second, func() bool {
		return a.nativeDiscovery.GetUntracked().pending == 0
	})
	screen.Type("id:native-sessions-search", "WorkBuddy")
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:native-session-row")) == 1 })
	screen.Press("id:native-session-row")
	screen.WaitUntil(5*time.Second, func() bool {
		p := a.nativeDiscovery.GetUntracked().preview
		return p != nil && p.text == "workbuddy-original"
	})
	screen.WaitFor("id:native-preview-text", 5*time.Second)
	if len(ws.Sessions.GetUntracked()) != 6 || a.active() != reopened {
		t.Fatal("preview created a session or replaced the active conversation")
	}
	screen.Press("id:native-preview-back")
	screen.WaitFor("id:native-session-row", 5*time.Second)
	screen.Post(func() { a.nativeDiscoveryQuery.Set("list-only-original") })
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:native-session-row")) == 1 })
	screen.Press("id:native-session-row")
	screen.WaitFor("id:native-preview-text", 5*time.Second)
	preview := a.nativeDiscovery.GetUntracked().preview
	if preview == nil || preview.ref.SessionID != "list-only-original" || preview.ref.resumable || preview.loading {
		t.Fatalf("list-only session was not available as metadata: %+v", preview)
	}
}

func TestNativeAgentSessionMergesFileAndProtocolResults(t *testing.T) {
	local := nativeAgentSession{PresetID: "opencode", SessionID: "original", source: "opencode", path: "opencode.db#original", Title: "Local title"}
	listed := nativeAgentSession{PresetID: "opencode", SessionID: "original", name: "OpenCode", Title: "Live title", resumable: true}
	for _, order := range [][2]nativeAgentSession{{local, listed}, {listed, local}} {
		rows := mergeNativeSessionRows(order[:1], order[1:])
		if len(rows) != 1 || !rows[0].resumable || rows[0].Title != listed.Title || rows[0].path != local.path ||
			rows[0].source != local.source || rows[0].name != listed.name {
			t.Fatalf("merge lost provider binding or local preview: %+v", rows)
		}
	}
}

func writeNativeSessionFixture(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestFakeNativeAgentSession(t *testing.T) {
	provider := os.Getenv("PIDECK_NATIVE_FIXTURE")
	if provider == "" {
		return
	}
	scanner, encoder := bufio.NewScanner(os.Stdin), json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		var request struct {
			ID     int
			Method string
			Params struct {
				Cwd, SessionID, Cursor string
			}
		}
		if err := json.Unmarshal(scanner.Bytes(), &request); err != nil {
			os.Exit(2)
		}
		reply := map[string]any{"jsonrpc": "2.0", "id": request.ID}
		params := request.Params
		update := func(kind, text string) {
			_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{
				"sessionId": params.SessionID, "update": map[string]any{"sessionUpdate": kind,
					"content": map[string]string{"type": "text", "text": text}},
			}})
		}
		switch request.Method {
		case "initialize":
			reply["result"] = map[string]any{"protocolVersion": 1,
				"agentCapabilities": map[string]any{"loadSession": provider != "list-only",
					"sessionCapabilities": map[string]any{"list": map[string]any{}}}}
		case "session/list":
			if params.Cursor == "" {
				reply["result"] = map[string]any{"sessions": []map[string]string{
					{"sessionId": provider + "-outside", "cwd": filepath.Dir(params.Cwd)},
				}, "nextCursor": "second"}
			} else {
				reply["result"] = map[string]any{"sessions": []map[string]string{
					{"sessionId": provider + "-original", "cwd": params.Cwd, "title": provider + "-original"},
				}}
			}
		case "session/load":
			cwd, _ := os.Getwd()
			if pathKey(params.Cwd) != pathKey(cwd) {
				os.Exit(3)
			}
			if params.SessionID == "codebuddy-unavailable" {
				reply["error"] = map[string]any{"code": -32000, "message": "missing original"}
			} else {
				if params.SessionID != provider+"-original" {
					os.Exit(3)
				}
				update("user_message_chunk", params.SessionID)
				update("agent_message_chunk", "original answer")
				reply["result"] = map[string]any{}
			}
		case "session/prompt":
			if params.SessionID != provider+"-original" {
				os.Exit(4)
			}
			update("agent_message_chunk", "same original session")
			reply["result"] = map[string]string{"stopReason": "end_turn"}
		case "session/new":
			reply["result"] = map[string]string{"sessionId": "wrong-new-id"}
		}
		_ = encoder.Encode(reply)
	}
	os.Exit(0)
}
