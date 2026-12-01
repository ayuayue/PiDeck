//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"testing"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func composerSendFixture(t *testing.T) (*app, *nsgotest.App, *session) {
	t.Helper()
	if nsgotest.Target() != "" {
		t.Skip("injects the native submit/change/IME event ordering in the headless host")
	}
	a, screen, s := chatDesignFixture(t, 0)
	screen.Post(func() {
		s.agentClosed = true // Queue locally; never start a real agent.
		s.runningSig.Set(true)
		s.sendMode.Set(deliveryFollowUp)
		a.trustProject(a.workspaceFor(s.Target, s.WS))
	})
	screen.Focus("id:composer")
	return a, screen, s
}

func TestComposerSubmitUsesNativeText(t *testing.T) {
	for _, tc := range []struct {
		name, draft, text string
		image             bool
	}{
		{name: "latest suffix", draft: "已同步的前半句", text: "已同步的前半句，还有刚输入的后半句。"},
		{name: "first edit", text: "刚输入的完整一句话。"},
		{name: "image and first edit", text: "这张图的问题在这里。", image: true},
		{name: "image and latest suffix", draft: "看看", text: "看看这张图里最后一行。", image: true},
		{name: "selection replacement", draft: "前文旧内容后文", text: "前文新内容后文"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, screen, s := composerSendFixture(t)
			if tc.draft != "" {
				screen.Type("id:composer", tc.draft)
			}
			if tc.image {
				data := queueTestPNG(t)
				screen.Post(func() {
					s.images.Set([]remotewire.Image{{Name: "picture.png", MimeType: "image/png", Data: data}})
				})
				screen.Settle()
			}
			// Return carries the native field's full value even when its last
			// change report has not reached the controlled draft yet.
			screen.Report(nsgotest.Event{Kind: nsgotest.EventSubmitEditing, ID: screen.Find("id:composer").ID, Text: tc.text})
			assertComposerSent(t, screen, s, tc.text, tc.image)
		})
	}
}

func TestComposerSendWaitsForNativeCompositionCommit(t *testing.T) {
	for _, tc := range []struct {
		name, draft, composing, text, action string
		image                                bool
	}{
		{name: "short dictation", composing: "好", text: "好", action: "button"},
		{name: "pinyin commits candidates", composing: "nihao", text: "你好", action: "button"},
		{name: "image and uncommitted text", composing: "看这里", text: "看这里", action: "button", image: true},
		{name: "committed prefix and image", draft: "请检查", composing: "最后一行", text: "请检查最后一行", action: "button", image: true},
		{name: "long dictation after prefix", draft: "补充：", composing: strings.Repeat("这是输入法尚未提交的文字。", 3), text: "补充：" + strings.Repeat("这是输入法尚未提交的文字。", 3), action: "button"},
		{name: "selection replacement", draft: "前文旧内容后文", composing: "新内容", text: "前文新内容后文", action: "button"},
		{name: "send command", draft: "前半句", composing: "后半句", text: "前半句后半句", action: "command"},
		{name: "queue action", draft: "前半句", composing: "后半句", text: "前半句后半句", action: "queue"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, screen, s := composerSendFixture(t)
			if tc.draft != "" {
				screen.Type("id:composer", tc.draft)
			}
			if tc.image {
				data := queueTestPNG(t)
				screen.Post(func() {
					s.images.Set([]remotewire.Image{{Name: "picture.png", MimeType: "image/png", Data: data}})
				})
				screen.Settle()
			}
			screen.Compose("id:composer", tc.composing)
			if !screen.Enabled("id:composer-send") {
				t.Fatal("visible composing text must enable Send without an extra space")
			}
			switch tc.action {
			case "command":
				screen.Post(a.send)
			case "queue":
				screen.Post(func() { a.sendDraft(s, deliveryFollowUp) })
			default:
				screen.Press("id:composer-send")
				// A second click while the native commit is pending is not a
				// second message and must not take just the attachment.
				screen.Press("id:composer-send")
			}
			screen.Settle()
			if got := s.sending.GetUntracked(); len(got) != 0 {
				t.Fatalf("sent before the IME committed the complete text: %+v", got)
			}
			if got := s.draft.GetUntracked(); got != tc.draft {
				t.Fatalf("draft cleared before commit: %q, want %q", got, tc.draft)
			}
			id := screen.Find("id:composer").ID
			// The headless host blurs without owning an IME to commit. Supply
			// its later full change and end; Blur alone must not send a prefix.
			// Never rebuild the text from a composing substring.
			screen.Report(nsgotest.Event{Kind: nsgotest.EventChangeText, ID: id, Text: tc.text, Count: 1000})
			screen.Compose("id:composer", "")
			assertComposerSent(t, screen, s, tc.text, tc.image)
			screen.Type("id:composer", tc.composing)
			if got := s.draft.GetUntracked(); got != tc.composing || !screen.Enabled("id:composer-send") {
				t.Fatalf("next draft needs an extra edit to activate Send: %q", got)
			}
		})
	}
}

func assertComposerSent(t *testing.T, screen *nsgotest.App, s *session, text string, image bool) {
	t.Helper()
	messages := s.sending.GetUntracked()
	if len(messages) != 1 {
		t.Fatalf("sent %d messages, want exactly one", len(messages))
	}
	wantImages := 0
	if image {
		wantImages = 1
	}
	if messages[0].Text != text || len(messages[0].Images) != wantImages {
		t.Fatalf("sent text = %q, images = %d; want %q, %d", messages[0].Text, len(messages[0].Images), text, wantImages)
	}
	if got := s.draft.GetUntracked(); got != "" || len(s.images.GetUntracked()) != 0 {
		t.Fatalf("sent draft remains: %q, images = %d", got, len(s.images.GetUntracked()))
	}
	if got := screen.Find("id:composer").Text; got != "" {
		t.Fatalf("native field still contains sent text: %q", got)
	}
	if !screen.Exists("id:composer-stop") {
		t.Fatal("empty composer must return to Stop while the turn is running")
	}
}
