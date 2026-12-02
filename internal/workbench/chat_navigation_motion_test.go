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

func chatNavigationMotionFixture(t *testing.T, count int, appReduced, systemReduced bool, options ...nsgotest.Option) (*app, *nsgotest.App, *session) {
	t.Helper()
	fakeProviders(t)
	home, project := t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	// These interactions only use fixture sessions. Keep a real pi probe
	// from recreating files after the test has removed its config directory.
	cfg := config{Version: configVersion, Theme: "light", SidebarOpen: true, ReduceEffects: appReduced,
		PiExecutable: filepath.Join(home, "missing-pi"),
		Workspaces:   []workspaceCfg{{Path: project, Name: "Motion fixture", Expanded: true}}}
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	var built *app
	var reading *session
	options = append([]nsgotest.Option{nsgotest.Size(1280, 860), nsgotest.Environment(core.Environment{
		OS: core.OSWindows, Idiom: core.IdiomDesktop, ReduceMotion: systemReduced,
	})}, options...)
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
	}, options...)
	t.Cleanup(built.closeDiag)
	t.Cleanup(sessionDraftWrites.Wait)
	screen.WaitFor("id:chat-transcript", 5*time.Second)
	// The initial Git command and directory read can hold the temporary
	// project open on Windows after the transcript is already visible.
	screen.WaitUntil(5*time.Second, func() bool {
		var ready bool
		onNativeUI(t, screen, built, func() {
			ready = built.git.state.GetUntracked().Checked && !built.files.busy.GetUntracked()
		})
		return ready
	})
	return built, screen, reading
}

func thinkingChatMotionFixture(t *testing.T, options ...nsgotest.Option) (*app, *nsgotest.App, *session) {
	t.Helper()
	a, screen, s := chatNavigationMotionFixture(t, 48, false, false, options...)
	onNativeUI(t, screen, a, func() {
		s.conversation.JumpToLatest()
		s.turns.Update(func(turns []turn) []turn {
			return append(slices.Clone(turns), turn{ID: "motion-live", Prompt: "Live motion prompt", Start: a.cx.Now(), Status: chat.Running})
		})
		s.window.Set(49)
		s.streamThinking.Set("Checking the next operation.")
	})
	screen.WaitFor(`id:transcript-turn-motion-live >> text:"思考中"`, 5*time.Second)
	return a, screen, s
}

func TestThinkingTurnUsesOneActivityIndicator(t *testing.T) {
	const live = "id:transcript-turn-motion-live"
	const progress = live + " >> role:progressbar"
	a, screen, s := thinkingChatMotionFixture(t, nsgotest.ManualFrames())
	screen.Find(live + ` >> id:process-g:motion-live-m0/p0 >> text:"正在思考"`)
	screen.Find(live + ` >> text:"Checking the next operation."`)
	if got := len(screen.QueryMounted(progress)); got != 1 {
		t.Fatalf("live thinking mounts %d progress indicators, want 1", got)
	}
	indicator := live + " >> id:turn-activity-indicator"
	if view := screen.Find(indicator); view.Props.Label != "正在思考" || !view.Props.Value.NoNow {
		t.Fatalf("progress label=%q value=%+v, want indeterminate thinking status", view.Props.Label, view.Props.Value)
	}
	checkMotion := func(moving bool) {
		t.Helper()
		before := screen.Find(indicator).Animated.Rotate
		screen.Advance(200 * time.Millisecond)
		if after := screen.Find(indicator).Animated.Rotate; (after != before) != moving {
			t.Fatalf("activity rotation %v to %v, want moving=%t", before, after, moving)
		}
	}
	checkMotion(true)
	onNativeUI(t, screen, a, func() { a.reduceEffects.Set(true) })
	checkMotion(false)

	onNativeUI(t, screen, a, func() {
		s.streamThinking.Set("")
		s.turns.Update(func(current []turn) []turn {
			turns := slices.Clone(current)
			turns[len(turns)-1].Status = chat.Completed
			turns[len(turns)-1].Final = "Finished."
			return turns
		})
	})
	screen.WaitFor(live+` >> text:"Finished."`, 5*time.Second)
	if got := len(screen.QueryMounted(progress)); got != 0 {
		t.Fatalf("completed turn mounts %d progress indicators, want 0", got)
	}
}

func TestTranscriptFadesWhenReadingHistory(t *testing.T) {
	_, screen, _ := thinkingChatMotionFixture(t)
	const transcript = "id:chat-transcript"
	const latest = "role:button 跳到最新消息"
	const bottom = 2 // Scroll.Edges order is top, right, bottom, left.
	checkAtEnd := func() {
		t.Helper()
		screen.WaitUntil(5*time.Second, func() bool {
			view := screen.Find(transcript)
			return view.Content.Height-view.Frame.Size.Height-view.Offset.Y <= 2
		})
		if edge := screen.Find(transcript).Scroll.Edges[bottom]; edge.Band() != 0 {
			t.Fatalf("transcript at the latest message draws a %v-point bottom edge", edge.Band())
		}
	}
	checkAtEnd()

	screen.Scroll(transcript, -420)
	screen.WaitFor(latest, 5*time.Second)
	if edge := screen.Find(transcript).Scroll.Edges[bottom]; edge.Drawn() != core.EdgeEffectSoft {
		t.Fatalf("reading history draws bottom edge %v with extent %v, want a soft edge", edge.Drawn(), edge.Extent)
	}

	screen.Press(latest)
	screen.WaitForGone(latest, 5*time.Second)
	checkAtEnd()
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
