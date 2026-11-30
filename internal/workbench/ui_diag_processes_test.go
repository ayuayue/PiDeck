//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestDiagnosticsProcessTextRedactsOnlyStderr(t *testing.T) {
	p := procInfo{Name: "token=visible-name", Detail: "/fixture/project?token=visible-detail", State: "运行中",
		Stderr: "first token=stderr-token\nAuthorization: Bearer stderr-bearer\nhttps://stderr-user:stderr-pass@example.test/path?token=stderr-query\nlast line"}
	original := p
	got := diagProcessText(p)
	for _, secret := range []string{"stderr-token", "stderr-bearer", "stderr-user", "stderr-pass", "stderr-query"} {
		if strings.Contains(got, secret) {
			t.Errorf("process text contains stderr secret %q: %q", secret, got)
		}
	}
	if !strings.Contains(got, p.Name) || !strings.Contains(got, "\n"+p.Detail+"\n") {
		t.Fatalf("process name or detail was changed: %q", got)
	}
	if strings.Count(got, "\n") != 5 || !strings.HasSuffix(got, "\nlast line") {
		t.Fatalf("stderr line structure was changed: %q", got)
	}
	if p != original {
		t.Fatalf("process snapshot was changed: got %+v, want %+v", p, original)
	}
}

type diagnosticsACPInput struct{ closed chan struct{} }

func (in *diagnosticsACPInput) Write(p []byte) (int, error) { return len(p), nil }
func (in *diagnosticsACPInput) Close() error {
	close(in.closed)
	return nil
}

func TestDiagnosticsWarmACPStopsOnlyExpectedClient(t *testing.T) {
	for _, unconditional := range []bool{false, true} {
		t.Run(fmt.Sprintf("unconditional=%t", unconditional), func(t *testing.T) {
			exited := make(chan struct{})
			close(exited)
			oldInput := &diagnosticsACPInput{closed: make(chan struct{})}
			newInput := &diagnosticsACPInput{closed: make(chan struct{})}
			oldClient := &acpClient{in: oldInput, exited: exited}
			newClient := &acpClient{in: newInput, exited: exited}
			a := &app{acpWarm: &warmACP{Preset: acpPreset{ID: "same-preset"}, C: oldClient}}
			picked := a.processList()
			if len(picked) != 1 || picked[0].acp != oldClient {
				t.Fatalf("warm process snapshot does not retain its client: %+v", picked)
			}
			// Replace the spare after the diagnostics snapshot recheck, before stopProcess.
			replacement := &warmACP{Preset: acpPreset{ID: "same-preset"}, C: newClient}
			a.acpWarm = replacement
			a.stopProcess(picked[0])
			if a.warmACPInfo() != replacement {
				t.Fatal("an old snapshot retired the replacement client with the same preset and PID")
			}
			select {
			case <-oldInput.closed:
				t.Fatal("the stale snapshot stopped a client no longer owned by the warm slot")
			default:
			}
			if unconditional {
				a.retireWarmACP("", nil)
			} else {
				a.stopProcess(a.processList()[0])
			}
			if a.warmACPInfo() != nil {
				t.Fatal("the current warm client was not retired")
			}
			select {
			case <-newInput.closed:
			case <-time.After(time.Second):
				t.Fatal("the retired warm client was not stopped")
			}
		})
	}
}

func TestDiagnosticsStopsOnlyCurrentOwnedProcesses(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	var built *app
	nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = newApp(cx)
		return core.View{}
	})
	var tabs []*termTab
	for _, id := range []string{"selected", "restarted", "unselected", "exited"} {
		tabs = append(tabs, &termTab{ID: id, Title: core.NewSignal(built.cx, id),
			state: core.NewSignal(built.cx, termRunning), run: 1})
	}
	built.term.tabs.Set(tabs)
	picked := built.processList()
	// The same terminal tab can restart while confirmation is open.
	tabs[1].run++
	tabs[3].state.Set(termExited)
	built.stopDiagProcesses([]procInfo{picked[0], picked[1], picked[3], {Kind: "shell", ID: "foreign", CanStop: true}})
	if !tabs[0].closed {
		t.Fatal("the selected, current terminal was not stopped")
	}
	for _, tab := range tabs[1:] {
		if tab.closed {
			t.Fatalf("stopped a restarted, unselected or unavailable terminal: %s", tab.ID)
		}
	}
}

func TestDiagnosticsProcessSelectionAndPages(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = newApp(cx)
		return built.view()
	}, nsgotest.Size(1200, 860))
	screen.Press("label:设置")
	screen.Press("id:settings-tab-diagnostics")
	screen.WaitFor("id:diag-tab-processes", 5*time.Second)
	screen.Press("id:diag-tab-processes")
	rows := make(diagProcs, 23)
	for i := range rows {
		rows[i] = procInfo{Kind: "shell", ID: fmt.Sprint(i), Name: fmt.Sprintf("fixture-%02d", i),
			Detail: "/fixture/project", State: "运行中", CanStop: i != 0}
	}
	built.diagProcs.Set(&rows)
	screen.Settle()
	if got := len(screen.Query("role:checkbox")) - 1; got != 10 {
		t.Fatalf("first page contains %d rows, want 10", got)
	}
	screen.Press("id:diag-process-select-page")
	screen.WaitFor("text:"+apptext.T("已选择 %d 个进程", 9), 5*time.Second)
	screen.Press("id:diag-process-copy-selected")
	if strings.Count(screen.Clipboard, "/fixture/project") != 9 || strings.Contains(screen.Clipboard, "fixture-00") {
		t.Fatalf("copied selection includes an unavailable process or misses rows: %q", screen.Clipboard)
	}
	screen.Press("id:diag-process-pages >> label:" + apptext.T("下一页"))
	screen.Press("id:diag-process-select-page")
	screen.WaitFor("text:"+apptext.T("已选择 %d 个进程", 19), 5*time.Second)
	screen.Press("id:diag-process-stop-selected")
	screen.WaitFor("id:confirm-cancel", 5*time.Second)
	screen.WaitFor("text:"+apptext.T("停止选中的 %d 个进程？", 19), 5*time.Second)
	screen.Press("id:confirm-cancel")
	// A poll must preserve the page and its selection, without rebuilding
	// the surrounding browser. Disappeared and restarted rows are excluded.
	updated := append(diagProcs(nil), rows...)
	updated[10].PID = 42
	built.diagProcs.Set(&updated)
	screen.Settle()
	screen.WaitFor("text:"+apptext.T("已选择 %d 个进程", 18), 5*time.Second)
	screen.WaitFor("text:fixture-10", 5*time.Second)
	screen.Type("id:diag-process-query", "fixture-22")
	// Typing advances the test clock and may run the app's real process
	// poll, which has no fixture processes. Publish the next fixture poll.
	built.diagProcs.Set(&updated)
	screen.Settle()
	screen.WaitFor("id:diag-process-row-shell-22", 5*time.Second)
	if got := len(screen.Query("role:checkbox")) - 1; got != 1 {
		t.Fatalf("filtered process list contains %d rows, want 1", got)
	}
}
