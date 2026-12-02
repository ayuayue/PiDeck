//go:build !js && !android && !ios

package workbench

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

// Hold the real worker's first completion, without adding an I/O hook to the
// app. Only Post uses this scope; restore the UI scope before rendering busy.
// The bounded receive lets fast filesystem/CLI operations stay visibly pending
// until the test has exercised the form, while preserving their actual result.
func holdFormCompletion(t *testing.T, screen *nsgotest.App, a *app, submit func()) func() {
	t.Helper()
	var completion func()
	screen.Post(func() {
		original := a.cx
		original.Batch(func() {
			posts := make(chan func(), 1)
			gate := core.NewRoot(core.RootOptions{Post: func(fn func()) { posts <- fn }})
			original.Cleanup(gate.Dispose)
			a.cx = gate
			defer func() { a.cx = original }()
			submit()
			timer := time.NewTimer(5 * time.Second)
			defer timer.Stop()
			select {
			case completion = <-posts:
			case <-timer.C:
				t.Error("form worker did not post its completion within 5 seconds")
			}
		})
	})
	screen.Settle()
	if completion == nil {
		t.Fatal("missing form completion")
	}
	return func() {
		screen.Post(func() { a.cx.Batch(completion) })
		screen.Settle()
	}
}

func asyncFormFixture(t *testing.T, form string, st *store) (*nsgotest.App, *app) {
	t.Helper()
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = pluginFileActionApp(cx, st)
		a.lifetime = cx.Context()
		a.toaster = ui.NewToaster(cx)
		a.chatWidthPctSig = core.NewSignal(cx, chatWidthPctDefault)
		a.promptImportOpen, a.promptImportBusy = core.NewSignal(cx, false), core.NewSignal(cx, false)
		a.promptImportURL, a.promptImportErr = core.NewSignal(cx, ""), core.NewSignal(cx, "")
		a.prompts = core.NewSignalFunc(cx, []promptItem(nil), nil)
		a.pluginNewOpen = core.NewSignal(cx, false)
		a.pluginNewID, a.pluginNewName, a.pluginNewDesc = core.NewSignal(cx, ""), core.NewSignal(cx, ""), core.NewSignal(cx, "")
		a.mcpAddOpen, a.mcpAddBusy = core.NewSignal(cx, false), core.NewSignal(cx, false)
		a.mcpName, a.mcpURL, a.mcpCommand, a.mcpDesc = core.NewSignal(cx, ""), core.NewSignal(cx, ""), core.NewSignal(cx, ""), core.NewSignal(cx, "")
		a.mcpLocal, a.mcpAddErr = core.NewSignal(cx, false), core.NewSignal(cx, "")
		// Keep unrelated inventory refreshes outside the standalone form fixture.
		a.mcpBusy, a.mcpErr = core.NewSignal(cx, true), core.NewSignal(cx, "")
		a.mcpServers = core.NewSignalFunc(cx, []mcpServer(nil), nil)
		a.resourcesLoading = core.NewSignal(cx, true)
		a.resourceBrowser()
		switch form {
		case "import":
			a.openPromptImport()
			return a.promptImportDialog()
		case "plugin":
			a.openPluginNew()
			return a.pluginNewDialog()
		case "mcp":
			a.openMCPAdd()
			return a.mcpDialog()
		case "template":
			a.openNewResourcePrompt()
			return a.resourcePromptDialog()
		default:
			t.Fatalf("unknown form %q", form)
			return nil
		}
	}, nsgotest.Size(1000, 850), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))
	return screen, a
}

func busyFormStore(t *testing.T) *store {
	t.Helper()
	st, err := newStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func assertBusyForm(t *testing.T, screen *nsgotest.App, dialog, cancel string, fields map[string]string, reopen func()) {
	t.Helper()
	// A field that held focus before submitting must also reject later keys.
	screen.Key("x")
	for selector, want := range fields {
		field := screen.Find(selector)
		if !field.Input.Readonly && !field.Props.Disabled {
			t.Errorf("%s remains editable while saving", selector)
		}
		if got := screen.Find(selector).Text; got != want {
			t.Errorf("%s changed while saving: got %q, want %q", selector, got, want)
		}
	}
	button := screen.Find(cancel)
	if !button.Props.Disabled {
		t.Errorf("%s remains enabled while saving", cancel)
	}
	screen.Key("Escape")
	if !screen.Exists(dialog) {
		t.Errorf("Escape closed %s while saving", dialog)
	} else {
		// Press the backdrop at the window's top left, outside the surface.
		frame := screen.Find(dialog).WindowFrame()
		screen.PressAt(dialog, core.Point{X: 2 - frame.Origin.X, Y: 2 - frame.Origin.Y})
		if !screen.Exists(dialog) {
			t.Errorf("backdrop closed %s while saving", dialog)
		}
	}
	screen.Post(reopen)
	screen.Settle()
	for selector, want := range fields {
		if got := screen.Find(selector).Text; got != want {
			t.Errorf("reopen reset %s: got %q, want %q", selector, got, want)
		}
	}
}

func assertFormEditable(t *testing.T, screen *nsgotest.App, fields map[string]string) {
	t.Helper()
	for selector := range fields {
		if screen.Find(selector).Input.Readonly || !screen.Enabled(selector) {
			t.Fatalf("%s remained frozen after failure", selector)
		}
		before := screen.Find(selector).Text
		screen.Type(selector, "-retry")
		if got := screen.Find(selector).Text; got != before+"-retry" {
			t.Fatalf("%s did not accept an edit after failure: %q", selector, got)
		}
	}
}

func TestPromptImportBusyOwnsFormUntilCompletion(t *testing.T) {
	for _, fail := range []bool{false, true} {
		name := "success"
		if fail {
			name = "failure"
		}
		t.Run(name, func(t *testing.T) {
			started, release := make(chan struct{}), make(chan struct{})
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if requests.Add(1) == 1 {
					close(started)
				}
				select {
				case <-release:
				case <-r.Context().Done():
					return
				}
				if fail {
					http.Error(w, "fixture refused", http.StatusServiceUnavailable)
					return
				}
				_, _ = w.Write([]byte(`{"prompts":[{"title":"Busy fixture","body":"Submitted body"}]}`))
			}))
			defer server.Close()
			defer func() {
				if !channelClosed(release) {
					close(release)
				}
			}()
			screen, a := asyncFormFixture(t, "import", busyFormStore(t))
			url := server.URL + "/pack.json"
			screen.Type("id:prompt-import-url", url)
			screen.Press("id:prompt-import-go")
			screen.WaitUntil(5*time.Second, func() bool { return channelClosed(started) })
			assertBusyForm(t, screen, "id:prompt-import-dialog", "role:button "+apptext.T("取消"), map[string]string{"id:prompt-import-url": url}, a.openPromptImport)
			if !a.promptImportBusy.GetUntracked() {
				t.Error("reopening cleared the import guard")
			} else {
				screen.Post(a.importPromptURL)
				screen.Settle()
			}
			close(release)
			screen.WaitUntil(5*time.Second, func() bool { return !a.promptImportBusy.GetUntracked() })
			if got := requests.Load(); got != 1 {
				t.Errorf("duplicate import requests = %d, want 1", got)
			}
			if fail {
				if !a.promptImportOpen.GetUntracked() || a.promptImportErr.GetUntracked() != "HTTP 503" || a.promptImportURL.GetUntracked() != url {
					t.Fatalf("failed import discarded draft/error: open=%v url=%q err=%q", a.promptImportOpen.GetUntracked(), a.promptImportURL.GetUntracked(), a.promptImportErr.GetUntracked())
				}
				assertFormEditable(t, screen, map[string]string{"id:prompt-import-url": url})
				screen.Press("role:button " + apptext.T("取消"))
				screen.WaitForGone("id:prompt-import-dialog", 5*time.Second)
			} else {
				screen.WaitForGone("id:prompt-import-dialog", 5*time.Second)
				if list := a.loadPrompts(); len(list) != 1 || list[0].Body != "Submitted body" {
					t.Fatalf("import result = %+v", list)
				}
			}
		})
	}
}

func TestPluginNewBusyOwnsFormUntilCompletion(t *testing.T) {
	for _, fail := range []bool{false, true} {
		name := "success"
		if fail {
			name = "failure"
		}
		t.Run(name, func(t *testing.T) {
			screen, a := asyncFormFixture(t, "plugin", busyFormStore(t))
			id := "busy-plugin"
			if fail {
				id = "invalid/id"
			}
			fields := map[string]string{"id:plugin-new-id": id, "id:plugin-new-name": "Submitted name", "id:plugin-new-desc": "Submitted description"}
			for selector, value := range fields {
				screen.Type(selector, value)
			}
			finish := holdFormCompletion(t, screen, a, a.createPluginFromDialog)
			assertBusyForm(t, screen, "id:plugin-new", "role:button "+apptext.T("取消"), fields, a.openPluginNew)
			if !a.pluginFileBusy.GetUntracked() {
				t.Error("reopening cleared the plugin file guard")
			}
			screen.Post(a.createPluginFromDialog)
			screen.Settle()
			finish()
			screen.WaitUntil(5*time.Second, func() bool { return !a.pluginFileBusy.GetUntracked() })
			if fail {
				if !a.pluginNewOpen.GetUntracked() || a.pluginNewID.GetUntracked() != id || a.pluginNewDesc.GetUntracked() != "Submitted description" {
					t.Fatal("failed creation discarded the plugin draft")
				}
				if events := a.diagSnapshot(); len(events) != 1 || events[0].Level != "warn" || !strings.Contains(events[0].Text, apptext.T("建不了这个插件")) {
					t.Fatalf("plugin failure notifications = %+v", events)
				}
				assertFormEditable(t, screen, fields)
				screen.Press("role:button " + apptext.T("取消"))
				screen.WaitForGone("id:plugin-new", 5*time.Second)
			} else {
				screen.WaitForGone("id:plugin-new", 5*time.Second)
				p := a.installedPlugin(id)
				if p == nil || p.Name != "Submitted name" || p.Description != "Submitted description" {
					t.Fatalf("created plugin = %+v", p)
				}
			}
		})
	}
}

func mcpBusyCommand(t *testing.T, fail bool) (string, string) {
	t.Helper()
	dir := t.TempDir()
	name, body := "pi", "#!/bin/sh\nif [ \"$2\" = list ]; then printf '{\"servers\":[]}'; exit 0; fi\nprintf '%s\\n' \"$*\" >> \"$(dirname \"$0\")/args.txt\"\n"
	if fail {
		body += "echo 'fixture refused'\nexit 1\n"
	}
	if runtime.GOOS == "windows" {
		name = "pi.cmd"
		body = "@echo off\r\nif \"%~2\"==\"list\" (\r\n echo {\"servers\":[]}\r\n exit /b 0\r\n)\r\necho %*>>\"%~dp0args.txt\"\r\n"
		if fail {
			body += "echo fixture refused\r\nexit /b 1\r\n"
		}
	}
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	return path, filepath.Join(dir, "args.txt")
}

func TestMCPAddBusyFreezesFieldsAndScope(t *testing.T) {
	for _, fail := range []bool{false, true} {
		name := "success"
		if fail {
			name = "failure"
		}
		t.Run(name, func(t *testing.T) {
			screen, a := asyncFormFixture(t, "mcp", busyFormStore(t))
			pi, argsFile := mcpBusyCommand(t, fail)
			screen.Post(func() { a.cfg.PiExecutable = pi })
			screen.Settle()
			fields := map[string]string{"id:mcp-name": "busy-server", "id:mcp-url": "http://127.0.0.1/mcp", "id:mcp-command": "fixture-command", "id:mcp-desc": "Submitted description"}
			for selector, value := range fields {
				screen.Type(selector, value)
			}
			finish := holdFormCompletion(t, screen, a, a.addMCPServer)
			assertBusyForm(t, screen, "id:mcp-dialog", "id:mcp-cancel", fields, a.openMCPAdd)
			local := "role:radio " + apptext.T("本项目")
			for _, scope := range []string{local, "role:radio " + apptext.T("全局")} {
				if screen.Enabled(scope) {
					t.Error("MCP scope remains editable while adding")
					screen.Press(scope)
				}
			}
			if a.mcpLocal.GetUntracked() {
				t.Error("MCP scope changed during add")
			}
			screen.Post(a.addMCPServer)
			screen.Settle()
			finish()
			screen.WaitUntil(5*time.Second, func() bool { return !a.mcpAddBusy.GetUntracked() })
			if fail {
				if !a.mcpAddOpen.GetUntracked() || a.mcpAddErr.GetUntracked() != "fixture refused" || a.mcpDesc.GetUntracked() != "Submitted description" {
					t.Fatal("failed MCP add discarded the draft or CLI error")
				}
				assertFormEditable(t, screen, fields)
				if !screen.Enabled(local) {
					t.Fatal("failed MCP add left its scope frozen")
				}
				screen.Press(local)
				if !a.mcpLocal.GetUntracked() {
					t.Fatal("MCP scope did not accept a change after failure")
				}
				screen.Press("id:mcp-cancel")
				screen.WaitForGone("id:mcp-dialog", 5*time.Second)
			} else {
				screen.WaitForGone("id:mcp-dialog", 5*time.Second)
			}
			raw, err := os.ReadFile(argsFile)
			if err != nil || len(strings.FieldsFunc(strings.TrimSpace(string(raw)), func(r rune) bool { return r == '\n' })) != 1 || !strings.Contains(string(raw), "busy-server") || !strings.Contains(string(raw), "Submitted description") {
				t.Fatalf("submitted MCP command = %q, err=%v", raw, err)
			}
		})
	}
}

func TestResourcePromptBusyOwnsSubmittedDraft(t *testing.T) {
	for _, fail := range []bool{false, true} {
		name := "success"
		if fail {
			name = "failure"
		}
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			t.Setenv("PIDECK_V2_PI_CONFIG", root)
			screen, a := asyncFormFixture(t, "template", busyFormStore(t))
			v := a.resourceBrowser()
			command := "busy-template"
			if fail {
				command = "invalid/name"
			}
			fields := map[string]string{"id:resource-prompt-name": command, "id:resource-prompt-description": "Submitted description", "id:resource-prompt-body": "Submitted $ARGUMENTS and $1"}
			for selector, value := range fields {
				screen.Type(selector, value)
			}
			finish := holdFormCompletion(t, screen, a, a.saveNewResourcePrompt)
			assertBusyForm(t, screen, "id:resource-prompt-dialog", "id:resource-prompt-cancel", fields, a.openNewResourcePrompt)
			screen.Post(a.saveNewResourcePrompt)
			screen.Settle()
			finish()
			screen.WaitUntil(5*time.Second, func() bool { return !v.promptBusy.GetUntracked() })
			if fail {
				if !v.promptNew.GetUntracked() || v.promptErr.GetUntracked() == "" || v.promptBody.GetUntracked() != fields["id:resource-prompt-body"] {
					t.Fatal("failed template save discarded draft/error")
				}
				assertFormEditable(t, screen, fields)
				screen.Press("id:resource-prompt-cancel")
				screen.WaitForGone("id:resource-prompt-dialog", 5*time.Second)
			} else {
				screen.WaitForGone("id:resource-prompt-dialog", 5*time.Second)
				list := readPiPromptTemplatesAt(filepath.Join(root, "prompts"))
				if len(list) != 1 || list[0].Name != command || list[0].Description != "Submitted description" || list[0].Body != fields["id:resource-prompt-body"] {
					t.Fatalf("saved templates = %+v", list)
				}
			}
		})
	}
}
