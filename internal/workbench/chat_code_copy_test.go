//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestChatCodeCopyShowsSuccessToast(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("checks the headless clipboard and chat notification callback")
	}
	for _, wrap := range []bool{false, true} {
		t.Run(fmt.Sprintf("wrap=%t", wrap), func(t *testing.T) {
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				cx.SetTheme(viewkit.Theme())
				a := &app{cx: cx, toaster: ui.NewToaster(cx)}
				behavior := a.chatReferences(&session{})
				return core.View{Style: ui.FillRest, Children: []core.Node{
					viewkit.MarkdownLive(nil, func() string { return "```go\nanswer := 42\n```" }, nil,
						0, 0, core.Style{}, func() bool { return wrap }, viewkit.MarkdownBehavior{OnCodeCopy: behavior.OnCodeCopy}),
					ui.Toasts{Toaster: a.toaster, TestID: "copy-toasts"},
				}}
			}, nsgotest.Size(720, 480))
			screen.Press("role:button " + apptext.T("复制"))
			screen.WaitFor("id:copy-toasts >> text:"+apptext.T("已复制"), time.Second)
			if screen.Clipboard != "answer := 42" {
				t.Fatalf("chat code clipboard=%q, want only the code", screen.Clipboard)
			}
		})
	}
}
