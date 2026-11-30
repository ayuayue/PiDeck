//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func chatNavigationMotionFixture(t *testing.T, count int, appReduced, systemReduced bool) (*app, *nsgotest.App, *session) {
	t.Helper()
	fakeProviders(t)
	home, project := t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	cfg := config{Version: configVersion, Theme: "light", SidebarOpen: true, ReduceEffects: appReduced,
		Workspaces: []workspaceCfg{{Path: project, Name: "Motion fixture", Expanded: true}}}
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	var built *app
	var reading *session
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = newApp(cx)
		ws := built.workspaceOf(project)
		var sessions []*session
		for i := range 2 {
			s := built.blankSession(fmt.Sprintf("motion-session-%d", i), ws, fmt.Sprintf("Motion session %d", i))
			s.loaded.Set(true)
			s.agentClosed = true
			built.byID[s.ID] = s
			built.all = append(built.all, s)
			sessions = append(sessions, s)
		}
		reading = sessions[0]
		turns := make([]turn, count)
		for i := range turns {
			turns[i] = turn{ID: fmt.Sprintf("motion-turn-%d", i), Prompt: fmt.Sprintf("Motion prompt %d", i),
				Final: strings.Repeat("A paragraph that gives this historical turn some height.\n\n", 3), Status: chat.Completed}
		}
		reading.turns.Set(turns)
		ws.Sessions.Set(sessions)
		built.tabs.Set([]string{reading.ID, sessions[1].ID})
		built.activeID.Set(reading.ID)
		return built.view()
	}, nsgotest.Size(1280, 860), nsgotest.Environment(core.Environment{
		OS: core.OSWindows, Idiom: core.IdiomDesktop, ReduceMotion: systemReduced,
	}))
	t.Cleanup(built.closeDiag)
	t.Cleanup(sessionDraftWrites.Wait)
	screen.WaitFor("id:chat-transcript", 5*time.Second)
	return built, screen, reading
}

func TestChatNavigationRespectsReducedMotion(t *testing.T) {
	for _, mode := range []struct {
		name                      string
		appReduced, systemReduced bool
	}{
		{name: "animated"},
		{name: "app", appReduced: true},
		{name: "system", systemReduced: true},
	} {
		for _, count := range []int{12, 48} {
			for _, source := range []string{"outline", "axis"} {
				t.Run(fmt.Sprintf("%s/%d/%s", mode.name, count, source), func(t *testing.T) {
					built, screen, reading := chatNavigationMotionFixture(t, count, mode.appReduced, mode.systemReduced)
					before := len(screen.Find("id:chat-transcript").Scrolls)
					if source == "outline" {
						screen.Post(func() { built.outlineOpen.Set(true) })
						screen.WaitFor("id:outline-row >> nth=0", 5*time.Second)
						screen.Press("id:outline-row >> nth=0")
						screen.WaitForGone("id:outline-dialog", 5*time.Second)
					} else {
						screen.Press("id:axis-tick-0")
					}
					screen.WaitUntil(5*time.Second, func() bool {
						return len(screen.Find("id:chat-transcript").Scrolls) > before
					})
					wantAnimated := !mode.appReduced && !mode.systemReduced
					commands := screen.Find("id:chat-transcript").Scrolls[before:]
					animated := slices.ContainsFunc(commands, func(command nsgotest.ScrollCommand) bool { return command.Animated })
					if animated != wantAnimated {
						t.Fatalf("%s jump animated=%t, want %t; commands=%+v", source, animated, wantAnimated, commands)
					}
					if wantAnimated {
						// Changing the app setting must affect the next user jump.
						screen.Post(func() { built.reduceEffects.Set(true) })
						screen.Settle()
						before = len(screen.Find("id:chat-transcript").Scrolls)
						onNativeUI(t, screen, built, func() { built.jumpToTurnIndex(reading, count-1) })
						screen.WaitUntil(5*time.Second, func() bool { return len(screen.Find("id:chat-transcript").Scrolls) > before })
						for _, command := range screen.Find("id:chat-transcript").Scrolls[before:] {
							if command.Animated {
								t.Fatalf("jump after changing reduce effects still animates: %+v", command)
							}
						}
					}
				})
			}
		}
	}
}
