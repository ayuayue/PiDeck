package viewkit

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	_ "github.com/nsgo-dev/nsgo"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestMain(m *testing.M) { nsgotest.Main(m) }

const markdownCopyCode = "func hello() {\n\tfmt.Println(\"你好，world\")\n}"

func markdownCopyFixture(t *testing.T, wrap, streaming bool) (*nsgotest.App, *core.Scope, *core.Signal[string]) {
	t.Helper()
	var scope *core.Scope
	var text *core.Signal[string]
	options := []nsgotest.Option{nsgotest.Size(720, 480), nsgotest.Idiom(core.IdiomDesktop)}
	if nsgotest.Target() == "" {
		options = append(options, nsgotest.ManualFrames())
	}
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		scope = cx
		cx.SetTheme(Theme())
		text = core.NewSignal(cx, "```go\n"+markdownCopyCode+"\n```")
		if streaming {
			text.Set("```go\nfunc hello() {")
		}
		return core.View{Style: core.Style{FlexGrow: 1, Gap: 12, Padding: core.All(16)}, Children: []core.Node{
			ui.Input{TestID: "composer", Value: func() string { return "keep this draft" }},
			MarkdownLive(nil, text.Get, func() bool { return streaming }, 0, 0, core.Style{}, func() bool { return wrap }),
		}}
	}, options...)
	return screen, scope, text
}

func TestMarkdownCodeCopy(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("the native clipboard is verified separately")
	}
	for _, wrap := range []bool{false, true} {
		for _, streaming := range []bool{false, true} {
			t.Run(fmt.Sprintf("wrap=%t/streaming=%t", wrap, streaming), func(t *testing.T) {
				screen, _, text := markdownCopyFixture(t, wrap, streaming)
				if streaming {
					screen.Post(func() { text.Set("```go\n" + markdownCopyCode + "\n```") })
					screen.Settle()
				}
				screen.Clipboard = "before copy"
				screen.Press("id:composer")
				screen.Press("role:button " + apptext.T("复制"))
				if screen.Clipboard != markdownCopyCode {
					t.Fatalf("copied code = %q, want %q", screen.Clipboard, markdownCopyCode)
				}
			})
		}
	}
}

func TestMarkdownCodeCopyFeedback(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("uses the deterministic receipt clock")
	}
	for _, wrap := range []bool{false, true} {
		t.Run(fmt.Sprintf("wrap=%t", wrap), func(t *testing.T) {
			screen, _, _ := markdownCopyFixture(t, wrap, false)
			screen.Press("role:button " + apptext.T("复制"))
			screen.Find("text:" + apptext.T("已复制"))
			screen.Advance(time.Second)
			screen.Press("role:button /" + apptext.T("复制") + "/")
			screen.Advance(time.Second)
			screen.Find("text:" + apptext.T("已复制"))
			screen.Advance(time.Second)
			if len(screen.Query("text:"+apptext.T("已复制"))) != 0 {
				t.Fatal("copy receipt did not reset")
			}
			screen.Find("role:button " + apptext.T("复制"))
		})
	}
}

func TestMarkdownCodeCopyNotifiesHost(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("checks the headless clipboard and host callback together")
	}
	for _, wrap := range []bool{false, true} {
		t.Run(fmt.Sprintf("wrap=%t", wrap), func(t *testing.T) {
			copies := 0
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				cx.SetTheme(Theme())
				return MarkdownLive(nil, func() string { return "```go\n" + markdownCopyCode + "\n```" }, nil,
					0, 0, core.Style{}, func() bool { return wrap }, MarkdownBehavior{OnCodeCopy: func() { copies++ }})
			}, nsgotest.Size(720, 480), nsgotest.ManualFrames())
			screen.Press("role:button " + apptext.T("复制"))
			if copies != 1 || screen.Clipboard != markdownCopyCode {
				t.Fatalf("copy notifications=%d clipboard=%q, want one notification and the full code", copies, screen.Clipboard)
			}
		})
	}
}

func TestNativeMarkdownCodeCopy(t *testing.T) {
	if target := nsgotest.Target(); target != "windows" && target != "macos" {
		t.Skip("checks native pointer input while preserving the desktop clipboard formats")
	}
	for _, wrap := range []bool{false, true} {
		t.Run(fmt.Sprintf("wrap=%t", wrap), func(t *testing.T) {
			screen, scope, _ := markdownCopyFixture(t, wrap, false)
			type snapshot struct {
				items []core.ClipboardItem
				err   error
			}
			saved := make(chan snapshot, 1)
			screen.Post(func() {
				scope.ReadClipboardItems(func(items []core.ClipboardItem, err error) { saved <- snapshot{items, err} })
			})
			screen.Settle()
			var before snapshot
			select {
			case before = <-saved:
			case <-time.After(5 * time.Second):
				t.Fatal("clipboard snapshot timed out")
			}
			if before.err != nil {
				t.Fatal(before.err)
			}
			t.Cleanup(func() {
				done := make(chan error, 1)
				screen.Post(func() { scope.WriteClipboardItems(before.items, func(err error) { done <- err }) })
				screen.Settle()
				select {
				case err := <-done:
					if err != nil {
						t.Error(err)
					}
				case <-time.After(5 * time.Second):
					t.Error("clipboard restore timed out")
				}
			})
			screen.Post(func() { scope.SetClipboard("before copy") })
			screen.Settle()
			screen.Press("id:composer")
			button := "role:button " + apptext.T("复制")
			screen.Screenshot(fmt.Sprintf("markdown/code-copy-rest-wrap-%t", wrap))
			screen.MouseDown(button, core.MouseButtonLeft)
			screen.Screenshot(fmt.Sprintf("markdown/code-copy-pressed-wrap-%t", wrap))
			screen.MouseUp(button, core.MouseButtonLeft)
			copied := make(chan string, 1)
			screen.Post(func() { scope.ReadClipboard(func(text string) { copied <- text }) })
			screen.Settle()
			select {
			case text := <-copied:
				if text != markdownCopyCode {
					t.Fatalf("native copied code = %q, want %q", text, markdownCopyCode)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("native clipboard read timed out")
			}
			screen.Find("text:" + apptext.T("已复制"))
			screen.Screenshot(fmt.Sprintf("markdown/code-copy-wrap-%t", wrap))
		})
	}
}
