//go:build !js && !android && !ios

package workbench

// Checks a tool call's whole command is readable: the header cuts it to one
// line, while the hover hint and the opened row keep every line.

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// TestToolInvocationKeepsEveryLine checks the one-line summary and the whole
// invocation are read from the same arguments, on the live path and when
// history is projected back.
func TestToolInvocationKeepsEveryLine(t *testing.T) {
	command := "npm run build\n  --filter web"
	args, err := json.Marshal(map[string]string{"command": command})
	if err != nil {
		t.Fatal(err)
	}
	if _, detail := toolSummary("bash", args); detail != "npm run build" {
		t.Fatalf("summary = %q, want the command's first line", detail)
	}
	if got := toolInvocation("bash", args); got != command {
		t.Fatalf("invocation = %q, want every line", got)
	}
	long, err := json.Marshal(map[string]string{"command": strings.Repeat("x", toolInvocationLimit+10)})
	if err != nil {
		t.Fatal(err)
	}
	if got := toolInvocation("bash", long); !strings.HasSuffix(got, "已截断") {
		t.Fatalf("long invocation = %q, want a truncation mark", got[len(got)-12:])
	}

	// A session read back from history keeps the whole command too.
	messages := []piMessage{
		{Role: "user", Content: json.RawMessage(`"跑一次构建"`)},
		{Role: "assistant", Content: rawJSON(t, []piContent{{Type: "toolCall", ID: "call-build", Name: "bash", Arguments: args}})},
	}
	turns := turnsFromMessages(messages)
	if len(turns) != 1 || len(turns[0].Steps) != 1 || len(turns[0].Steps[0].Tools) != 1 {
		t.Fatalf("history = %+v, want one turn with one call", turns)
	}
	if got := turns[0].Steps[0].Tools[0].Invocation; got != command {
		t.Fatalf("history invocation = %q, want every line", got)
	}
}

// TestToolRowShowsWholeCommand checks a multi-line command reaches the user:
// the hint over the closed row and the body of the opened row both read it
// in full, while the header keeps its one line.
func TestToolRowShowsWholeCommand(t *testing.T) {
	command := "npm run build\n  --filter web\n  --no-cache"
	run := toolRun{CallID: "call-build", Name: "bash", Action: "运行", Detail: "npm run build",
		Invocation: command, Output: "build ok", Status: chat.Completed}
	_, screen, _ := toolRowScreen(t, run)
	if got := len(screen.Query("text:--no-cache")); got != 0 {
		t.Fatalf("closed row shows the whole command %d times before hovering", got)
	}
	screen.Hover("label:运行 npm run build")
	screen.Advance(600 * time.Millisecond)
	screen.WaitFor("text:--no-cache", 5*time.Second)
	screen.HoverOut()

	// Opening the row keeps the whole command above its output.
	screen.Press("label:运行 npm run build")
	screen.WaitFor("text:--filter web", 5*time.Second)
	screen.WaitFor("text:build ok", 5*time.Second)
}

// toolRowScreen shows one tool row over a real app, on a desktop idiom so
// the hover hint follows the pointer.
func toolRowScreen(t *testing.T, run toolRun) (*app, *nsgotest.App, *session) {
	t.Helper()
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	project := t.TempDir()
	var built *app
	var sess *session
	t.Cleanup(closeAllPi)
	t.Cleanup(closeAllACP)
	t.Cleanup(sessionDraftWrites.Wait)
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = newApp(cx)
		ws := &workspace{Path: project, Name: "Fixture", Target: localTarget,
			Expanded: core.NewSignal(cx, true), Sessions: core.NewSignalFunc(cx, []*session(nil), nil),
			Pi: core.NewSignalFunc(cx, []*session(nil), nil), PiOpen: core.NewSignal(cx, false),
			PiLoading: core.NewSignal(cx, false), Visible: core.NewSignal(cx, 0)}
		built.workspaces.Set([]*workspace{ws})
		sess = built.blankSession("fixture-tool", ws, "检查工具行")
		ws.Sessions.Set([]*session{sess})
		return core.View{TestID: "tool-row-fixture", Style: core.Style{Padding: core.All(16), MinWidth: core.Pt(0)},
			Children: []core.Node{built.toolRow(sess, func() toolRun { return run })}}
	}, nsgotest.Size(900, 400), nsgotest.Idiom(core.IdiomDesktop))
	t.Cleanup(built.closeDiag)
	screen.WaitFor("id:tool-row-fixture", 5*time.Second)
	return built, screen, sess
}

// rawJSON is v as a message body.
func rawJSON(t *testing.T, v any) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}
