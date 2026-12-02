//go:build !js && !android && !ios

package workbench

// Checks the built-in chat: a session that belongs to no project, in a
// folder the app makes under its data.

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestBuiltinChat(t *testing.T) {
	if testing.Short() || nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	home := editorWorkspace(t)
	t.Setenv("PIDECK_V2_HOME", home)
	app := nsgotest.Start(t, Root, nsgotest.Size(1200, 800))
	app.WaitFor("id:welcome-chat", 5*time.Second)
	app.Press("id:welcome-chat")
	app.WaitFor("id:composer", 10*time.Second)
	app.WaitFor("id:chat-transcript", 5*time.Second)
	dir := filepath.Join(home, "chat")
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		t.Fatalf("chat folder: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(home, "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"chat": true`) {
		t.Fatalf("config has no chat workspace:\n%s", raw)
	}
	// The palette offers the same action, with its key.
	app.Press("id:rail-palette")
	app.WaitFor("text:新建对话（不绑定项目）", 5*time.Second)
	app.Key("escape")
}

// TestChatSessionTitleFromFirstPrompt checks a chat session does not stay
// named after its project: the first prompt names it, and a real name stays.
func TestChatSessionTitleFromFirstPrompt(t *testing.T) {
	built, screen := railFixture(t)
	var fresh, kept string
	screen.Post(func() {
		ws := built.ensureChatWorkspace()
		if ws == nil {
			return
		}
		s := built.blankSession("chat-fresh", ws, apptext.T("对话"))
		built.nameFromFirstPrompt(s, "番茄鸡蛋面怎么做")
		fresh = s.title.GetUntracked()
		s = built.blankSession("chat-named", ws, "番茄鸡蛋面")
		built.nameFromFirstPrompt(s, "换个问题")
		kept = s.title.GetUntracked()
	})
	screen.Settle()
	if fresh != "番茄鸡蛋面怎么做" {
		t.Fatalf("fresh chat title = %q, want the first prompt", fresh)
	}
	if kept != "番茄鸡蛋面" {
		t.Fatalf("named chat title = %q, want the name the session already had", kept)
	}
}
