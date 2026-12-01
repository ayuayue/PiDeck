//go:build !js && !android && !ios

package workbench

// The app's state and the actions the screen calls. Signals hold what the
// views read; pi's events are folded in here, on the UI thread.

import (
	"encoding/base64"
	"fmt"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// planPrompt wraps a request so pi plans before it edits.
func planPrompt(text string) string {
	return apptext.T("请先不要改任何文件。先给出一个可执行的计划：") + "\n" +
		apptext.T("1. 分步骤说明要改什么、改哪些文件；") + "\n" +
		apptext.T("2. 每步的验证方式；") + "\n" +
		apptext.T("3. 可能的风险与回滚。") + "\n" +
		apptext.T("等我确认后再执行。") + "\n" + "\n" + text
}

// piPlanModeMarker selects PiDeck's plan-mode extension. The extension strips
// it before the model sees the message and switches pi to read-only tools.
const piPlanModeMarker = "__PI_DECK_PLAN_MODE__"

// planRequest picks the extension's marker when it is installed, and the
// plain text instructions otherwise.
func (a *app) planRequest(text string) string {
	if a.hasBundledExtension("pi-deck-plan-mode.ts") {
		return piPlanModeMarker + "\n" + text
	}
	return planPrompt(text)
}

// submitTurn starts a turn and returns its ID, or an empty ID if no turn started.
func (a *app) submitTurn(s *session, text string, images []remotewire.Image, plan bool) string {
	if s == nil || s.deleting || s.agentStopping || s.historyLoading || s.resourcesReloading() || s.busyNow() || a.byID[s.ID] != s {
		return ""
	}
	if ws := a.workspaceFor(s.Target, s.WS); ws != nil && !a.projectTrusted(ws) {
		a.askTrust(ws, func() { a.submitTurn(s, text, images, plan) })
		return ""
	}
	a.fixTab(s.ID)
	s.cancelPrewarm()
	s.prewarming = false
	original := text
	goal := modeOn(s, modeGoal)
	if goal {
		s.goalRounds++
		s.goalPaused.Set(false)
		s.goalPauseReason = ""
		if s.goalText == "" {
			s.goalText = original
		}
		a.bumpSessionUI(s)
	}
	pending := &pendingTurnPrompt{turnID: fmt.Sprintf("t%d", a.cx.Now().UnixNano())}
	a.cx.Batch(func() {
		if s.title.GetUntracked() == "新会话" || s.title.GetUntracked() == "" || s.title.GetUntracked() == "未命名会话" {
			name := viewkit.FirstLine(original, 28)
			if name == "" {
				name = "图片消息"
			}
			s.title.Set(name)
			if a.st != nil {
				a.st.edit(func(c *config) { c.Titles[s.ID] = name })
			}
		}
		s.pendingPrompt = pending
		model := ""
		if s.backend != "acp" {
			model = s.model.GetUntracked().ID
		}
		s.turns.Update(func(ts []turn) []turn {
			return append(ts, turn{ID: pending.turnID, Prompt: original, Images: images, Status: chat.Running, Start: a.cx.Now(),
				Model: model, Plan: plan, Goal: goal, preparingPrompt: s.personaID != "" || plan})
		})
		s.status.Set(statusStarting)
		s.runningSig.Set(true)
		s.notice.Set("")
		s.conversation.JumpToLatest()
		a.touch(s)
		a.prepareTurnPrompt(s, pending, text, images, plan, goal)
	})
	a.emit(eventTurnStart, appEvent{Session: s, Data: map[string]string{
		"plan": fmt.Sprintf("%t", plan), "backend": s.backend, "prompt": viewkit.FirstLine(original, 200),
	}})
	return pending.turnID
}

// pendingTurnPrompt owns preparation and startup until the prompt is sent.
// Its identity also distinguishes two submissions on the same clock tick.
type pendingTurnPrompt struct{ turnID string }

func (a *app) pendingTurnCurrent(s *session, pending *pendingTurnPrompt) bool {
	if s.pendingPrompt != pending || s.deleting || s.agentStopping || a.byID[s.ID] != s {
		return false
	}
	ts := s.turns.GetUntracked()
	return len(ts) > 0 && ts[len(ts)-1].ID == pending.turnID && ts[len(ts)-1].running()
}

// prepareTurnPrompt reads only captured file/plugin inputs off the UI thread.
// An ordinary prompt has nothing to read and takes the immediate path.
func (a *app) prepareTurnPrompt(s *session, pending *pendingTurnPrompt, text string, images []remotewire.Image, plan, goal bool) {
	if !goal {
		text = goalExitPrompt(text, s.turns.GetUntracked())
	}
	publish := func(text string) {
		if !a.pendingTurnCurrent(s, pending) {
			if s.pendingPrompt == pending {
				s.pendingPrompt = nil
			}
			return
		}
		source := text
		if plan {
			source = strings.TrimSpace(strings.TrimPrefix(source, piPlanModeMarker))
		}
		s.turns.Update(func(ts []turn) []turn {
			t := &ts[len(ts)-1]
			t.sourcePrompt = source
			t.preparingPrompt = false
			return ts
		})
		a.ensureEngine(s, func() {
			if !a.pendingTurnCurrent(s, pending) {
				return
			}
			s.pendingPrompt = nil
			if s.backend == "acp" {
				a.acpPrompt(s, pending.turnID, text, images)
			} else {
				a.prompt(s, pending.turnID, text, images)
			}
		})
	}
	if s.personaID == "" && !plan {
		if goal {
			text = goalPrompt(text)
		}
		publish(text)
		return
	}
	id, dir, cx := s.personaID, a.agentsDir(), a.cx
	plugins := a.withPluginAgents(nil)
	// planRequest only needs the data directory to inspect extension files.
	reader := &app{dataDir: a.dataDir}
	go func() {
		if id != "" {
			if p := agentIn(mergeAgents(readAgentList(dir), plugins), id); p != nil {
				text = personaPrompt(p.Prompt, text)
			}
		}
		if plan {
			text = reader.planRequest(text)
		}
		if goal {
			text = goalPrompt(text)
		}
		cx.Post(func() { publish(text) })
	}()
}

// steer sends a message into the running turn, waiting for pi if it is
// still starting.
func (a *app) steer(s *session, text string, images []remotewire.Image) {
	a.enqueueSteer(s, newQueuedMessage(a.cx.Now(), text, images))
	a.cx.Batch(func() {
		s.turns.Update(func(ts []turn) []turn {
			for i := len(ts) - 1; i >= 0; i-- {
				if ts[i].running() {
					ts[i].Steps = append(ts[i].Steps, turnStep{ID: "steer-" + fmt.Sprint(len(ts[i].Steps)),
						Note: apptext.T("发送引导"), Text: text})
					break
				}
			}
			return ts
		})
	})
}

// prompt sends a prompt command for a turn.
func (a *app) prompt(s *session, turnID, text string, images []remotewire.Image) {
	c := s.engine
	if c == nil {
		a.failTurn(s, turnID, "pi 没有就绪")
		return
	}
	cmd := map[string]any{"type": "prompt", "message": text}
	if imgs := encodeImages(images); imgs != nil {
		cmd["images"] = imgs
	}
	// Count pi's acceptance/hooks and provider waiting, but not process startup.
	s.reply = replyMeasurement{Start: a.cx.Now()}
	a.publishReplyPerf(s)
	var resp struct {
		Disposition string `json:"disposition"`
	}
	go func() {
		err := c.call(cmd, &resp, 60*time.Second)
		a.cx.Post(func() {
			if s.engine != c {
				return
			}
			switch {
			case err != nil:
				a.failTurn(s, turnID, err.Error())
			case resp.Disposition == "handled":
				a.finishTurn(s, turnID, chat.Completed, "")
			default:
				s.status.Set(statusRunning)
			}
		})
	}()
}

// encodeImages is a prompt's image blocks.
func encodeImages(images []remotewire.Image) []map[string]any {
	if len(images) == 0 {
		return nil
	}
	out := make([]map[string]any, 0, len(images))
	for _, img := range images {
		mime := img.MimeType
		if mime == "" {
			mime = "image/png"
		}
		out = append(out, map[string]any{"type": "image", "data": base64.StdEncoding.EncodeToString(img.Data), "mimeType": mime})
	}
	return out
}

// failTurn ends a turn with an error.
func (a *app) failTurn(s *session, turnID, why string) {
	a.clearLiveReply(s)
	a.cx.Batch(func() {
		s.status.Set(statusFailed)
		s.runningSig.Set(false)
		a.pauseFailedGoal(s)
		s.turns.Update(func(ts []turn) []turn {
			for i := range ts {
				if ts[i].ID == turnID {
					ts[i].Status = chat.Failed
					ts[i].Err = why
					ts[i].End = a.cx.Now()
				}
			}
			return ts
		})
	})
}

// finishTurn marks one turn done if it is still open.
func (a *app) finishTurn(s *session, turnID string, status chat.Status, errText string) {
	a.clearLiveReply(s)
	s.runningSig.Set(false)
	s.turns.Update(func(ts []turn) []turn {
		for i := range ts {
			if ts[i].ID == turnID && ts[i].running() {
				ts[i].Status = status
				ts[i].End = a.cx.Now()
				if errText != "" {
					ts[i].Err = errText
				}
			}
		}
		return ts
	})
	s.status.Set(statusIdle)
}

// stop aborts the run and clears anything queued behind it.
func (a *app) stop(s *session) {
	if s == nil {
		return
	}
	// A goal the user stops waits for them: it is not the agent failing.
	if modeOn(s, modeGoal) && s.goalPaused != nil {
		s.goalPauseReason = goalPauseDetail("cancelled")
		s.goalPaused.Set(true)
		a.bumpSessionUI(s)
	}
	s.sending.Set(nil)
	// A question the run waits on is let go too: stopping means stopping.
	a.cancelAsks(s)
	if pending := s.pendingPrompt; pending != nil {
		s.pendingPrompt = nil
		s.waiters = nil
		s.steering.Set(nil)
		if a.byID[s.ID] == s && s.busyNow() {
			a.finishTurn(s, pending.turnID, chat.Cancelled, "")
		}
		if s.engine != nil {
			a.editSteering(s, "", queueDelete, nil)
		}
		return
	}
	if s.backend == "acp" {
		if !s.busyNow() {
			return
		}
		a.stopACPTurn(s, acpStopManual)
		return
	}
	if s.engine == nil {
		return
	}
	if !s.busyNow() {
		return
	}
	c := s.engine
	a.runQueueCommand(s, func() func() {
		if err := c.call(map[string]any{"type": "clear_queue"}, nil, 10*time.Second); err != nil {
			// A session with nothing queued may refuse; abort still stands.
			_ = err
		}
		err := c.call(map[string]any{"type": "abort"}, nil, 60*time.Second)
		return func() {
			if s.engine != c {
				return
			}
			if err != nil {
				a.toast(ui.ToastError, "停止失败", err.Error())
			}
			// An earlier queue edit can restore a follow-up after stop began.
			s.sending.Set(nil)
			s.steering.Set(nil)
		}
	})
	s.status.Set(statusWaiting)
}

// compact asks pi to summarize the conversation.
func (a *app) compact(s *session) {
	a.compactWithInstructions(s, "")
}

// compactWithInstructions keeps the user's optional /compact guidance.
func (a *app) compactWithInstructions(s *session, instructions string) {
	if s == nil {
		return
	}
	if s.backend == "acp" {
		a.toast(ui.ToastInfo, "ACP 会话不支持压缩", "请在该 CLI 自己的界面里处理上下文。")
		return
	}
	a.ensureEngine(s, func() {
		if s.busyNow() || s.status.GetUntracked() == statusRunning || s.status.GetUntracked() == statusWaiting {
			a.toast(ui.ToastWarning, "先等这一轮结束", "运行中不能压缩上下文。")
			return
		}
		c := s.engine
		s.status.Set(statusWaiting)
		s.notice.Set(apptext.T("正在压缩上下文…"))
		go func() {
			var res struct {
				TokensBefore   int `json:"tokensBefore"`
				EstimatedAfter int `json:"estimatedTokensAfter"`
			}
			cmd := map[string]any{"type": "compact"}
			if instructions != "" {
				cmd["customInstructions"] = instructions
			}
			err := c.call(cmd, &res, 180*time.Second)
			a.cx.Post(func() {
				s.notice.Set("")
				if s.status.GetUntracked() == statusWaiting {
					s.status.Set(statusIdle)
				}
				if err != nil {
					a.toast(ui.ToastError, "压缩失败", err.Error())
					return
				}
				a.toast(ui.ToastSuccess, "上下文已压缩", fmt.Sprintf("%s → %s tokens", viewkit.Tokens(res.TokensBefore), viewkit.Tokens(res.EstimatedAfter)))
				a.startStats(s)
			})
		}()
	})
}
