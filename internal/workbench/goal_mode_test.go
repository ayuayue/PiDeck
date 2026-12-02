//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestGoalCompletionRequiresFinalMarker(t *testing.T) {
	for _, tc := range []struct {
		name, answer string
		want         goalState
	}{
		{"mention", "只有验证通过才会写目标已完成。", goalGoOnState},
		{"negation", "目标已完成？还没有。", goalGoOnState},
		{"blocked mention", "如果需要你的决定，我会提问。", goalGoOnState},
		{"blocked takes priority", "之前提到目标已完成。\n需要你的决定：选择部署环境。", goalBlockedState},
		{"done", "验证通过。\n目标已完成\n", goalFinishedState},
		{"trailing prose", "目标已完成\n还有一项没做。", goalGoOnState},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := goalNext("completed", tc.answer); got != tc.want {
				t.Fatalf("goalNext(%q)=%v, want %v", tc.answer, got, tc.want)
			}
		})
	}
}

func TestGoalModeWaitsForObjective(t *testing.T) {
	a, screen, s := newAskApp(t)
	screen.Post(func() {
		a.setAgentMode(s, modeGoal)
		a.pauseGoal(s)
		a.resumeGoal(s)
		a.onGoalTurn(appEvent{Session: s, Data: map[string]string{"status": "completed", "answer": "普通回合结束。"}})
	})
	screen.Advance(time.Second)
	if s.goalRounds != 0 || len(s.turns.GetUntracked()) != 0 || s.goalPaused.GetUntracked() {
		t.Fatal("selecting goal mode started an empty goal before the user submitted it")
	}
}

func TestGoalContinuationKeepsObjective(t *testing.T) {
	a, screen, s := newAskApp(t)
	objective := "优化登录页并验证窄窗口布局。"
	screen.Post(func() {
		a.setAgentMode(s, modeGoal)
		s.goalText = objective
		s.goalRounds = 1
		// Stop at engine startup, after the submitted prompt has been recorded.
		s.starting = true
	})
	screen.Settle()
	screen.Find("id:agent-mode-label")
	screen.Post(func() { a.submitGoalTurn(s) })
	screen.Settle()
	if got := screen.Find("id:agent-mode-label").Props.Label; !strings.Contains(got, "2") {
		t.Fatalf("mode chip did not update to round 2: %q", got)
	}
	if s.goalText != objective {
		t.Fatalf("objective changed to %q", s.goalText)
	}
	ts := s.turns.GetUntracked()
	if len(ts) != 1 || !strings.Contains(ts[0].sourcePrompt, objective) {
		t.Fatalf("continuation lost objective: %+v", ts)
	}
	if s.goalRounds != 2 {
		t.Fatalf("rounds=%d, want 2", s.goalRounds)
	}
}

func TestGoalExitResetsFollowingPrompts(t *testing.T) {
	for _, exit := range []string{"completed", "cleared", "restored", "persona"} {
		t.Run(exit, func(t *testing.T) {
			a, screen, s := newAskApp(t)
			objective, answer := "优化登录页", "验证通过。\n"+goalDoneMark
			screen.Post(func() {
				a.setAgentMode(s, modeGoal)
				s.goalText, s.goalRounds = objective, 1
				s.turns.Set([]turn{{ID: "goal", Prompt: objective, sourcePrompt: goalPrompt(objective),
					Goal: true, Final: answer, Status: chat.Completed}})
				switch exit {
				case "cleared":
					a.setAgentMode(s, modeNormal)
				case "restored":
					a.setAgentMode(s, modeNormal)
					// Reload a legacy prompt in another language: local Goal flags
					// do not survive reconstruction from the backend's history.
					legacy := "When done, write only 目标已完成 on the last line; if blocked, write 需要你的决定: ….\n\nGoal:\n" + objective
					prompt, _ := json.Marshal(legacy)
					final, _ := json.Marshal(answer)
					s.turns.Set(turnsFromMessages([]piMessage{{Role: "user", Content: prompt}, {Role: "assistant", Content: final}}))
				default:
					a.onGoalTurn(appEvent{Session: s, Data: map[string]string{"status": "completed", "answer": answer}})
				}
				if exit == "persona" {
					s.personaID = "review"
				}
				s.starting = true // record the prompt without launching a backend
			})
			screen.Settle()
			if modeOf(s) != modeNormal || s.goalText != "" {
				t.Fatal("the goal did not leave goal mode")
			}
			for round := 1; round <= 2; round++ {
				request := fmt.Sprintf("普通问题 %d", round)
				screen.Post(func() { a.submitTurn(s, request, nil, false) })
				screen.WaitUntil(5*time.Second, func() bool {
					ts := s.turns.GetUntracked()
					return len(ts) == round+1 && ts[round].sourcePrompt != ""
				})
				ts := s.turns.GetUntracked()
				got := ts[round]
				if !strings.Contains(got.sourcePrompt, "当前已退出目标模式。") ||
					!strings.Contains(got.sourcePrompt, "此前的自动续轮和固定结尾要求已失效") || !strings.HasSuffix(got.sourcePrompt, request) {
					t.Fatalf("normal round %d did not revoke the historical goal instructions: %q", round, got.sourcePrompt)
				}
				if got.Goal || got.Prompt != request || ts[0].Final != answer {
					t.Fatal("mode reset changed the visible prompt, original answer or turn kind")
				}
				screen.Post(func() {
					s.pendingPrompt, s.waiters = nil, nil
					a.finishTurn(s, got.ID, chat.Completed, "")
				})
				screen.Settle()
			}
			// A newly selected goal still uses its own completion protocol.
			screen.Post(func() {
				s.personaID = ""
				a.setAgentMode(s, modeGoal)
				a.submitTurn(s, "新的目标", nil, false)
			})
			screen.Settle()
			ts := s.turns.GetUntracked()
			got := ts[len(ts)-1]
			if !got.Goal || strings.Contains(got.sourcePrompt, "当前已退出目标模式。") ||
				!strings.Contains(got.sourcePrompt, "这些规则只适用于当前目标") {
				t.Fatalf("new goal did not retain scoped completion instructions: %q", got.sourcePrompt)
			}
		})
	}
}

func TestGoalCardStartsCompact(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	dir := t.TempDir()
	var a *app
	var s *session
	// Isolate the composer area so the fixed sidebar does not consume the
	// narrow widths being checked. Full-shell expansion is covered below.
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		s = a.blankSession("compact-goal", &workspace{Path: dir}, "目标")
		a.activeID.Set(s.ID)
		var editor core.Ref
		return core.View{TestID: "goal-surface", Style: ui.FillRest.Merge(core.Style{Padding: core.All(viewkit.PanelInset)}), Children: []core.Node{
			core.View{Style: ui.FillRest}, a.goalStrip(s), a.composer(s, &editor, func() core.Points { return 640 }),
		}}
	}, nsgotest.Size(1280, 640))
	t.Cleanup(configWrites.Wait)
	t.Cleanup(sessionDraftWrites.Wait)
	t.Cleanup(a.closeDiag)
	firstLine := strings.Repeat("保留完整目标，但默认只展示一行摘要。", 3)
	objective := firstLine + "\n" + strings.Repeat("展开后查看全部内容。\n", 16)
	screen.Post(func() {
		a.setAgentMode(s, modeGoal)
		s.goalText = objective
		s.goalRounds = 1
		s.turns.Set([]turn{{ID: "compact-goal", Prompt: objective, Start: a.cx.Now(), Status: chat.Running}})
		s.runningSig.Set(true)
		s.status.Set(statusRunning)
		a.bumpSessionUI(s)
	})
	for _, width := range []core.Points{1280, 480, 320} {
		screen.Resize(width, 640)
		card := screen.Find("id:goal-strip").Bounds()
		if card.Size.Height > 84 {
			t.Fatalf("%vpx: collapsed goal occupies %vpx, want at most 84px; card=%v pause=%v clear=%v", width, card.Size.Height, card, screen.Find("id:goal-pause").Bounds(), screen.Find("id:goal-clear").Bounds())
		}
		if screen.Exists("id:goal-objective-scroll") {
			t.Fatal("the full goal is expanded by default")
		}
		if got := screen.Find("id:goal-summary").Text; got != firstLine {
			t.Fatalf("summary = %q", got)
		}
		for _, id := range []string{"goal-toggle", "goal-pause", "goal-clear"} {
			b := screen.Find("id:" + id).Bounds()
			if b.Origin.X < card.Origin.X || b.Origin.X+b.Size.Width > card.Origin.X+card.Size.Width+1 ||
				b.Origin.Y < card.Origin.Y || b.Origin.Y+b.Size.Height > card.Origin.Y+card.Size.Height+1 {
				t.Fatalf("%vpx: %s outside card: %v / %v", width, id, b, card)
			}
		}
		shot(screen, fmt.Sprintf("goal-compact-%d", int(width)))
	}
	screen.Press("id:goal-pause")
	if card := screen.Find("id:goal-strip").Bounds(); card.Size.Height > 108 {
		t.Fatalf("paused goal occupies %vpx, want at most 108px", card.Size.Height)
	}
	screen.Find("id:goal-detail")
	shot(screen, "goal-compact-paused")
	screen.Press("id:goal-resume")
	screen.Press("id:goal-toggle")
	if got := screen.Find("id:goal-objective").Text; got != objective {
		t.Fatalf("expanded goal = %q, want %q", got, objective)
	}
	screen.Post(func() { s.goalRounds++; a.bumpSessionUI(s) })
	screen.Settle()
	if !screen.Exists("id:goal-objective-scroll") {
		t.Fatal("a new round collapsed the goal the user expanded")
	}
	screen.Press("id:goal-toggle")
	if screen.Exists("id:goal-objective-scroll") {
		t.Fatal("the user cannot collapse the full goal")
	}
	screen.Press("id:goal-toggle")
	screen.Post(func() { a.setAgentMode(s, modeNormal) })
	screen.Settle()
	if s.goalExpanded {
		t.Fatal("clearing a goal kept its expanded reading state")
	}
}

func TestGoalCardShowsFullObjective(t *testing.T) {
	a, screen, s := newAskApp(t)
	objective := "优化目标模式，保留最初的目标说明。\n让窄窗口也能阅读完整内容，确认最后一行。"
	screen.Post(func() {
		a.setAgentMode(s, modeGoal)
		s.goalText = objective
		s.goalRounds = 2
		s.turns.Set([]turn{{ID: "goal-current", Prompt: objective, Start: a.cx.Now(), Status: chat.Running}})
		s.runningSig.Set(true)
		s.status.Set(statusRunning)
		a.bumpSessionUI(s)
	})
	screen.Settle()
	screen.Press("id:goal-toggle")
	for _, size := range [][2]core.Points{{1280, 860}, {480, 640}} {
		screen.Resize(size[0], size[1])
		card := screen.Find("id:goal-strip").Bounds()
		text := screen.Find("id:goal-objective")
		if text.Text != objective {
			t.Fatalf("objective=%q, want %q", text.Text, objective)
		}
		pane := screen.Find("id:transcript").Bounds()
		for _, id := range []string{"goal-pause", "goal-clear"} {
			b := screen.Find("id:" + id).Bounds()
			if b.Origin.X < card.Origin.X || b.Origin.X+b.Size.Width > card.Origin.X+card.Size.Width+1 ||
				b.Origin.Y < pane.Origin.Y || b.Origin.Y+b.Size.Height > pane.Origin.Y+pane.Size.Height {
				t.Fatalf("%s outside card or pane: %v / %v / %v", id, b, card, pane)
			}
		}
		shot(screen, fmt.Sprintf("goal-review-%d", int(size[0])))
	}
	screen.Press("id:goal-pause")
	screen.Find("id:goal-resume")
	if got := screen.Find("id:goal-detail").Text; got != "已暂停自动推进；当前轮次仍会完成。" {
		t.Fatalf("pause detail = %q", got)
	}
	shot(screen, "goal-paused")
	screen.Press("id:goal-resume")
	screen.Find("id:goal-pause")
	if s.goalPaused.GetUntracked() {
		t.Fatal("goal remains paused")
	}
	// No continuation can start while the current turn is still running.
	if s.goalRounds != 2 {
		t.Fatalf("resume started an overlapping turn: rounds=%d", s.goalRounds)
	}
}

func TestGoalCardLongObjective(t *testing.T) {
	a, screen, s := newAskApp(t)
	objective := strings.Repeat("完整保留原始目标，并检查每一步的验证结果。\n", 16) + "最后一行：交付可核对的结果。"
	screen.Post(func() {
		a.setAgentMode(s, modeGoal)
		s.goalText = objective
		s.goalRounds = 1
		s.turns.Set([]turn{{ID: "long-goal", Start: a.cx.Now(), Status: chat.Running}})
		s.runningSig.Set(true)
		s.status.Set(statusRunning)
		a.bumpSessionUI(s)
	})
	screen.Resize(480, 640)
	screen.Press("id:goal-toggle")
	viewport := screen.Find("id:goal-objective-scroll").Bounds()
	content := screen.Find("id:goal-objective").Bounds()
	if content.Size.Height <= viewport.Size.Height || viewport.Size.Height <= 0 {
		t.Fatalf("long goal needs a bounded viewport: %v / %v", content, viewport)
	}
	if content.Origin.X+content.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
		t.Fatalf("goal overlaps the scroll gutter: %v / %v", content, viewport)
	}
	screen.Scroll("id:goal-objective-scroll", screen.Find("id:goal-objective-scroll").Content.Height)
	end := screen.Find("id:goal-objective").WindowFrame()
	if end.Origin.Y+end.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
		t.Fatalf("goal ending is not reachable: %v / %v", end, viewport)
	}
	pane := screen.Find("id:transcript").Bounds()
	for _, id := range []string{"goal-pause", "goal-clear"} {
		b := screen.Find("id:" + id).Bounds()
		if b.Origin.Y+b.Size.Height > pane.Origin.Y+pane.Size.Height {
			t.Fatalf("%s is offscreen: %v / %v", id, b, pane)
		}
	}
	shot(screen, "goal-long-objective")
}

func TestGoalContinuesPastRoundTwelve(t *testing.T) {
	const objective = "完成原始目标"
	for _, action := range []string{"automatic", "resume"} {
		t.Run(action, func(t *testing.T) {
			a, screen, s := newAskApp(t)
			screen.Post(func() {
				a.setAgentMode(s, modeGoal)
				s.goalText = objective
				s.goalRounds = 12
				s.starting = true // record the prompt without launching a backend
				if action == "resume" {
					a.pauseGoal(s)
				} else {
					a.onGoalTurn(appEvent{Session: s, Data: map[string]string{"status": "completed", "answer": "还需要继续验证。"}})
				}
			})
			if action == "resume" {
				screen.Settle()
				screen.Press("id:goal-resume")
			}
			screen.Advance(time.Second)
			if s.goalRounds != 13 || s.goalPaused.GetUntracked() || s.goalText != objective {
				t.Fatalf("want round 13 with the same active goal, got round=%d paused=%v goal=%q detail=%q",
					s.goalRounds, s.goalPaused.GetUntracked(), s.goalText, s.goalPauseReason)
			}
			turns := s.turns.GetUntracked()
			if len(turns) != 1 || !strings.Contains(turns[0].sourcePrompt, "第 13 轮") || !strings.HasSuffix(turns[0].sourcePrompt, objective) {
				t.Fatalf("want a continuation prompt for round 13 with the original goal, got %+v", turns)
			}
			screen.Find("id:goal-strip >> text:第 13 轮")
		})
	}
}

func TestGoalPausedCompletion(t *testing.T) {
	a, screen, s := newAskApp(t)
	screen.Post(func() {
		a.setAgentMode(s, modeGoal)
		s.goalText = "完成目标"
		s.goalRounds = 1
		a.pauseGoal(s)
		a.onGoalTurn(appEvent{Session: s, Data: map[string]string{"status": "completed", "answer": "验证通过。\n目标已完成"}})
	})
	screen.Settle()
	if modeOf(s) != modeNormal || s.goalText != "" || screen.Exists("id:goal-strip") {
		t.Fatal("pausing future rounds hid completion of the current round")
	}
}

func TestGoalDelayedContinuation(t *testing.T) {
	for _, action := range []string{"continue", "pause", "clear", "queue", "remove"} {
		t.Run(action, func(t *testing.T) {
			a, screen, s := newAskApp(t)
			screen.Post(func() {
				a.setAgentMode(s, modeGoal)
				s.goalText = "完成目标"
				s.goalRounds = 1
				s.starting = true
				a.onGoalTurn(appEvent{Session: s, Data: map[string]string{"status": "completed", "answer": "继续验证。"}})
				switch action {
				case "pause":
					a.pauseGoal(s)
				case "clear":
					a.setAgentMode(s, modeNormal)
				case "queue":
					s.sending.Set([]queuedMessage{{ID: "queued-goal", Text: "用户补充"}})
				case "remove":
					delete(a.byID, s.ID)
				}
			})
			screen.Advance(time.Second)
			ts := s.turns.GetUntracked()
			if action == "continue" {
				if len(ts) != 1 || s.goalRounds != 2 || !strings.Contains(ts[0].sourcePrompt, "完成目标") {
					t.Fatalf("continuation = %+v, rounds=%d", ts, s.goalRounds)
				}
			} else if len(ts) != 0 {
				t.Fatalf("stale continuation after %s: %+v", action, ts)
			}
		})
	}
}

func TestGoalFailurePauses(t *testing.T) {
	a, screen, s := newAskApp(t)
	screen.Post(func() {
		a.setAgentMode(s, modeGoal)
		s.goalText = "完成目标"
		s.goalRounds = 1
		s.turns.Set([]turn{{ID: "failed-goal", Status: chat.Running, Goal: true}})
		a.failTurn(s, "failed-goal", "test failure")
	})
	screen.Settle()
	if !s.goalPaused.GetUntracked() {
		t.Fatal("failed goal still advertises automatic progress")
	}
	screen.Find("id:goal-resume")
	if got := screen.Find("id:goal-detail").Text; got != "本轮执行失败；可继续重试，或发送消息调整目标。" {
		t.Fatalf("failure detail = %q", got)
	}
	screen.Advance(time.Second)
	if len(s.turns.GetUntracked()) != 1 {
		t.Fatal("failed goal continued automatically")
	}
}
