//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMCPAddFailureKeepsScaledDraftAndRetryReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, height := range []core.Points{640, 520} {
			t.Run(fmt.Sprintf("font%g/height%g", scale, height), func(t *testing.T) {
				a, screen := welcomeLayoutFixture(t, scale, true, false)
				if runtime.GOOS == "windows" {
					t.Setenv("PATH", filepath.Join(os.Getenv("SystemRoot"), "System32"))
				}
				screen.Resize(960, height)
				screen.Press("id:welcome-primary")
				const name = "recovery-server"
				const url = "https://fixture.invalid/mcp"
				const description = "Preserve the MCP draft"
				problem := strings.Repeat("MCP fixture refused: repair the local server configuration.\n", 8) + "Final diagnostic line: retry after recovery."
				pi, argsFile, success := mcpRecoveryCommand(t, problem)
				local := height == 520
				onNativeUI(t, screen, a, func() {
					a.trustProject(a.activeWorkspace())
					a.cfg.PiExecutable = pi
					a.openMCPAdd()
					a.mcpName.Set(name)
					a.mcpURL.Set(url)
					a.mcpDesc.Set(description)
					a.mcpLocal.Set(local)
				})
				screen.WaitFor("id:mcp-dialog", 5*time.Second)
				fields := map[string]string{"mcp-name": name, "mcp-url": url, "mcp-command": "", "mcp-desc": description}
				inputs := map[string]uint64{}
				for id := range fields {
					views := screen.QueryMounted("id:" + id)
					if len(views) != 1 {
						t.Fatalf("the MCP form must mount one %s input: got %d", id, len(views))
					}
					inputs[id] = uint64(views[0].ID)
				}
				screen.Press("id:mcp-add-go")
				var failure string
				screen.WaitUntil(5*time.Second, func() bool {
					var finished bool
					onNativeUI(t, screen, a, func() {
						failure = a.mcpAddErr.GetUntracked()
						finished = !a.mcpAddBusy.GetUntracked() && failure != ""
					})
					return finished
				})
				if strings.ReplaceAll(failure, "\r\n", "\n") != problem {
					t.Errorf("the MCP CLI error lost diagnostic lines: got %q, want %q", failure, problem)
				}
				onNativeUI(t, screen, a, func() {
					if !a.mcpAddOpen.GetUntracked() || a.mcpLocal.GetUntracked() != local {
						t.Error("a failed MCP add changed the open form or selected scope")
					}
				})
				for id, want := range fields {
					views := screen.QueryMounted("id:" + id)
					if len(views) != 1 || uint64(views[0].ID) != inputs[id] || views[0].Text != want || views[0].Input.Readonly {
						t.Errorf("the failed MCP add replaced or changed its %s input", id)
					}
				}
				panel := screen.Find("id:mcp-dialog").Bounds()
				for _, id := range []string{"mcp-cancel", "mcp-add-go"} {
					settingsShellLabelFits(t, screen.Find("id:"+id), panel)
				}
				var errors []*nsgotest.View
				var walk func(*nsgotest.View)
				walk = func(v *nsgotest.View) {
					if v.Text == failure {
						errors = append(errors, v)
					}
					for _, child := range v.Children {
						walk(child)
					}
				}
				walk(screen.Find("id:mcp-dialog"))
				if len(errors) != 1 || errors[0].MaxLines != 0 {
					t.Errorf("the MCP error must be readable in full: matched=%d", len(errors))
				}
				forms := screen.QueryMounted("id:mcp-form-scroll")
				if len(forms) != 1 || forms[0].Bounds().Size.Height < viewkit.PanelControlSize*core.Points(scale) {
					t.Error("the failed MCP add must retain an editable form viewport")
				}
				if t.Failed() {
					return
				}
				errorView := errors[0]
				viewport := screen.Find("id:mcp-error-scroll").Bounds()
				if viewport.Size.Height <= 0 || viewport.Origin.Y < panel.Origin.Y || viewport.Origin.Y+viewport.Size.Height > panel.Origin.Y+panel.Size.Height {
					t.Errorf("the MCP error viewport escapes its dialog: error=%v panel=%v", viewport, panel)
				}
				if bounds := errorView.Bounds(); bounds.Origin.X < viewport.Origin.X-1 || bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
					t.Errorf("the MCP error overlaps its scrollbar inset: error=%v viewport=%v", bounds, viewport)
				}
				if errorView.Bounds().Size.Height > viewport.Size.Height+1 {
					before := errorView.Bounds().Origin.Y
					screen.Scroll("id:mcp-error-scroll", errorView.Bounds().Size.Height)
					after := screen.Find("id:mcp-error").Bounds()
					if after.Origin.Y >= before || after.Origin.Y+after.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
						t.Errorf("the last MCP error line cannot be scrolled into view: before=%g after=%v viewport=%v", before, after, viewport)
					}
				}
				if (scale == 2 && height == 520) || (scale == 1 && height == 640) {
					shot(screen, fmt.Sprintf("ui-audit/mcp-add-failure-font%g-height%g", scale, height))
				}
				for _, label := range []string{apptext.T("全局"), apptext.T("本项目")} {
					selector := "role:radio " + label
					screen.ScrollIntoView(selector)
					settingsShellLabelFits(t, screen.Find(selector), screen.Find("id:mcp-form-scroll").Bounds())
				}
				screen.ScrollIntoView("id:mcp-desc")
				screen.Focus("id:mcp-desc")
				screen.Key("mod+end")
				const correction = " after recovery"
				screen.Type("id:mcp-desc", correction)
				if view := screen.Find("id:mcp-desc"); uint64(view.ID) != inputs["mcp-desc"] || view.Text != description+correction {
					t.Error("editing the failed MCP form lost its input or corrected draft")
				}
				if err := os.WriteFile(pi, success, 0o755); err != nil {
					t.Fatal(err)
				}
				screen.Press("id:mcp-add-go")
				screen.WaitUntil(5*time.Second, func() bool {
					var saved bool
					onNativeUI(t, screen, a, func() {
						saved = !a.mcpAddBusy.GetUntracked() && !a.mcpAddOpen.GetUntracked() && a.mcpAddErr.GetUntracked() == "" && a.mcpLoaded && !a.mcpBusy.GetUntracked()
					})
					return saved
				})
				raw, err := os.ReadFile(argsFile)
				if err != nil {
					t.Fatal(err)
				}
				lines := strings.Split(strings.TrimSpace(strings.ReplaceAll(string(raw), "\r\n", "\n")), "\n")
				if len(lines) != 2 {
					t.Fatalf("the MCP retry must submit exactly two adds: got %q", raw)
				}
				for i, line := range lines {
					want := description
					if i == 1 {
						want += correction
					}
					submitted := line
					if runtime.GOOS == "windows" {
						submitted = strings.ReplaceAll(submitted, "\"", "")
					}
					if !strings.Contains(submitted, "mcp add "+name) || !strings.Contains(submitted, url) || !strings.Contains(submitted, want) || strings.Contains(submitted, " -l ") != local {
						t.Errorf("the MCP retry changed its submitted draft or scope: call=%d args=%q", i, line)
					}
				}
				onNativeUI(t, screen, a, a.openMCPAdd)
				screen.WaitFor("id:mcp-dialog", 5*time.Second)
				for id := range fields {
					if views := screen.QueryMounted("id:" + id); len(views) != 1 || views[0].Text != "" {
						t.Errorf("reopening MCP add retained the previous %s draft", id)
					}
				}
				field := screen.Find("id:mcp-name").Bounds()
				form := screen.Find("id:mcp-form-scroll").Bounds()
				if field.Origin.Y < form.Origin.Y-1 || field.Origin.Y+field.Size.Height > form.Origin.Y+form.Size.Height+1 {
					t.Errorf("reopening MCP add retained the previous scroll offset: field=%v form=%v", field, form)
				}
				screen.Key("Escape")
				screen.WaitForGone("id:mcp-dialog", 5*time.Second)
			})
		}
	}
}

func TestRunMCPKeepsCompleteFailure(t *testing.T) {
	want := strings.Repeat("MCP diagnostic line: configuration requires repair.\n", 8) + "Final diagnostic line."
	pi, _, _ := mcpRecoveryCommand(t, want)
	err := runMCP(pi, "", "mcp", "add", "recovery-server", "--url", "https://fixture.invalid/mcp")
	if err == nil || strings.ReplaceAll(err.Error(), "\r\n", "\n") != want {
		t.Fatalf("the MCP command lost its complete diagnostic: got %v, want %q", err, want)
	}
}

func mcpRecoveryCommand(t *testing.T, failure string) (string, string, []byte) {
	t.Helper()
	dir := t.TempDir()
	argsFile := filepath.Join(dir, "args.txt")
	name := "pi"
	body := "#!/bin/sh\nif [ \"$2\" = list ]; then printf '{\"servers\":[]}'; exit 0; fi\nprintf '%s\\n' \"$*\" >> '" + strings.ReplaceAll(argsFile, "'", "'\"'\"'") + "'\n"
	failed := body + "printf '%s\\n' '" + strings.ReplaceAll(failure, "\n", "' '") + "'\nexit 1\n"
	success := body + "exit 0\n"
	if runtime.GOOS == "windows" {
		name = "pi.cmd"
		body = "@echo off\r\nif \"%~2\"==\"list\" (\r\n echo {\"servers\":[]}\r\n exit /b 0\r\n)\r\necho %*>>\"" + argsFile + "\"\r\n"
		failed = body + "echo " + strings.ReplaceAll(failure, "\n", "\r\necho ") + "\r\nexit /b 1\r\n"
		success = body + "exit /b 0\r\n"
	}
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(failed), 0o755); err != nil {
		t.Fatal(err)
	}
	return path, argsFile, []byte(success)
}
