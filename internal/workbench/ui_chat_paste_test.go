//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestSentPastedTextStaysAFile(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("checks sent and reloaded message content in the headless host")
	}
	for _, tc := range []struct {
		name, text string
		files      int
		image      bool
	}{
		{name: "text and file", text: "请检查这份日志", files: 1},
		{name: "file alone", files: 1},
		{name: "multiple files and image", text: "比较两份内容", files: 2, image: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, screen, s := composerSendFixture(t)
			var files []pastedText
			for i := range tc.files {
				files = append(files, pastedText{Name: fmt.Sprintf("paste-20261201-120000-%04d.md", i),
					Text: strings.Repeat("这是一行不该在发送后自动展开的长文本。\n", 300)})
			}
			var images []remotewire.Image
			if tc.image {
				images = []remotewire.Image{{Name: "picture.png", MimeType: "image/png", Data: queueTestPNG(t)}}
			}
			screen.Post(func() {
				setPastedFiles(s, files)
				s.draft.Set(tc.text)
				s.images.Set(images)
			})
			screen.Settle()
			screen.Press("id:composer-send")
			screen.Settle()
			sent := s.sending.GetUntracked()
			if len(sent) != 1 || len(sent[0].Images) != len(images) {
				t.Fatalf("sent messages = %d; want one with %d images", len(sent), len(images))
			}
			payload := sent[0].Text
			screen.Post(func() {
				s.sending.Set(nil)
				s.turns.Set([]turn{{ID: "sent-paste", Prompt: payload, Images: sent[0].Images, Status: chat.Completed}})
			})
			screen.Settle()
			assertFiles := func() {
				t.Helper()
				cards := screen.Query("id:chat-prompt-file")
				if len(cards) != tc.files {
					t.Fatalf("sent file cards = %d, want %d", len(cards), tc.files)
				}
				bubble := screen.Find("id:chat-prompt-bubble").Bounds()
				for _, card := range cards {
					bounds := card.Bounds()
					if bounds.Origin.X < bubble.Origin.X+viewkit.PanelInset-1 ||
						bounds.Origin.X+bounds.Size.Width > bubble.Origin.X+bubble.Size.Width-viewkit.PanelInset+1 {
						t.Fatalf("file card %v exceeded the message's inner padding in %v", bounds, bubble)
					}
				}
				if tc.text == "" {
					if screen.Exists("id:chat-prompt-text") {
						t.Fatal("a file-only message rendered an expanded text body")
					}
				} else if got := screen.Find("id:chat-prompt-text").Text; got != tc.text {
					t.Fatalf("visible message text = %.80q, want %q", got, tc.text)
				}
				for _, f := range files {
					if !strings.Contains(payload, f.Text) {
						t.Fatal("the text sent to the model lost a file's contents")
					}
					if !screen.Exists("text:" + f.Name) {
						t.Fatalf("sent message lost file name %q", f.Name)
					}
				}
			}
			assertFiles()
			if len(pastedFiles(s)) != 0 {
				t.Fatal("sent attachments remain in the composer")
			}

			// Reload solely from recorded message text, without composer state
			// or a retained paste file on disk.
			blocks := []piContent{{Type: "text", Text: payload}}
			for _, img := range sent[0].Images {
				blocks = append(blocks, piContent{Type: "image", MimeType: img.MimeType, Data: base64.StdEncoding.EncodeToString(img.Data)})
			}
			content, err := json.Marshal(blocks)
			if err != nil {
				t.Fatal(err)
			}
			reloaded := turnsFromMessages([]piMessage{{Role: "user", Content: content}})
			if len(reloaded) != 1 || reloaded[0].sourcePrompt != payload || len(reloaded[0].Images) != len(images) {
				t.Fatal("the recorded prompt did not preserve its text and images")
			}
			for i, img := range images {
				if !bytes.Equal(reloaded[0].Images[i].Data, img.Data) {
					t.Fatal("the recorded prompt changed an image's contents")
				}
			}
			screen.Post(func() { s.turns.Set(reloaded) })
			screen.Settle()
			assertFiles()
			screen.Resize(780, 720)
			assertFiles()
		})
	}
}
