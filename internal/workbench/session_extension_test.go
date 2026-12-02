//go:build !js && !android && !ios

package workbench

import (
	"testing"

	"github.com/nsgo-dev/nsgo/core"
)

// The session-title extension marks its own automatic rename with a status.
// That marker is host metadata, not a second title for the composer footer.
func TestExtStatusSkipsAutoTitle(t *testing.T) {
	posts := make(chan func(), 1)
	cx := core.NewRoot(core.RootOptions{CheckCommits: true, Post: func(fn func()) { posts <- fn }})
	t.Cleanup(cx.Dispose)
	a := &app{cx: cx}
	s := &session{notice: core.NewSignal(cx, "")}
	s.extStatus = map[string]string{
		autoTitleStatusKey: "PiDeck RPC/ACP Agent 编排方案调研",
		"nul-fix":          "NUL → /dev/null",
	}

	a.refreshExtStatus(s)
	if got := s.notice.GetUntracked(); got != "NUL → /dev/null" {
		t.Fatalf("notice = %q, want only the user-facing status", got)
	}

	delete(s.extStatus, "nul-fix")
	a.refreshExtStatus(s)
	if got := s.notice.GetUntracked(); got != "" {
		t.Fatalf("notice = %q, want empty once only the title marker is left", got)
	}
}
