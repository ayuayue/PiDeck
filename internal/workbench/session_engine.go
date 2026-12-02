//go:build !js && !android && !ios

package workbench

// The app's state and the actions the screen calls. Signals hold what the
// views read; pi's events are folded in here, on the UI thread.

import (
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// ensureEngine starts pi for a session once, running then on the UI thread.
func (a *app) ensureEngine(s *session, then func()) {
	if s == nil || (s.orchestrationID != "" && s.agentClosed) || s.deleting || s.agentStopping || s.historyLoading || s.retryPendingNow() {
		return
	}
	s.cancelPrewarm()
	s.prewarming = false
	s.agentClosed = false
	if s.backend == "acp" {
		if s.acp != nil {
			if then != nil {
				then()
			}
			return
		}
		if then != nil {
			s.waiters = append(s.waiters, then)
		}
		a.ensureACPSession(s)
		return
	}
	if s.engine != nil && !s.starting {
		if s.phase.GetUntracked() == phaseReadingHistory {
			if then != nil {
				s.waiters = append(s.waiters, then)
			}
			return
		}
		if s.modelSelection.busy || s.modelSelection.model || s.modelSelection.thinking {
			if then != nil {
				s.waiters = append(s.waiters, then)
			}
			a.flushModelSelection(s)
			return
		}
		if then != nil {
			then()
		}
		return
	}
	if then != nil {
		s.waiters = append(s.waiters, then)
	}
	if s.starting {
		return
	}
	if info := a.env.GetUntracked(); info.Probed && info.PiError != "" && !s.Target.remote() {
		a.failSession(s, "找不到 pi 命令："+info.PiError)
		return
	}
	s.modelSelection.busy = false
	s.starting = true
	generation := s.piGeneration.Add(1)
	started := make(chan *piClient, 1)
	s.piStarting = started
	s.phase.Set(phaseLaunching)
	s.status.Set(statusStarting)
	withTrajectory := a.cfg.RecordTrajectory && !s.Target.remote() && !s.External && a.localToolsExtension != ""
	withBrowser := !s.Target.remote() && a.localToolsExtension != "" && a.browser.owner.GetUntracked() == s.ID
	withOrchestration := a.orchestration != nil && s.orchestrationID == "" && !s.Target.remote() && a.localToolsExtension != ""
	if w := s.warmPi; w != nil {
		// A prewarmed process carries no per-session tool server; when this
		// session needs one, boot a process that has it.
		if !withTrajectory && !withBrowser && !withOrchestration && !w.C.isClosed() {
			s.warmPi = nil
			s.phase.Set(phaseReadingState)
			go a.startEngineWarm(s, w.C, generation, started)
			return
		}
		s.warmPi = nil
		go w.C.stop()
	}
	go a.startEngine(s, generation, started, withTrajectory, withBrowser, withOrchestration)
}

// startEngineWarm takes over a prewarmed process: pi is already booted, so
// the session goes straight to reading its state.
func (a *app) startEngineWarm(s *session, c *piClient, generation uint64, started chan<- *piClient) {
	started <- c
	c.setHooks(hooks{
		onEvent: func(ev piEvent) { a.onPiEventGeneration(s, generation, ev) },
		onUI:    func(req uiRequest) { a.onPiUIGeneration(s, generation, req) },
		onExit:  func(err error) { a.onPiExit(s, generation, err) },
	})
	a.logEvent("info", "session", s.ID, "会话接管 pi 预热进程")
	a.engineState(s, c, generation)
}

// startEngine spawns pi and reads its state, off the UI thread.
func (a *app) startEngine(s *session, generation uint64, started chan<- *piClient, withTrajectory, withBrowser, withOrchestration bool) {
	sessionFile := ""
	if s.External || s.Target.remote() {
		sessionFile = s.File
	}
	var local piLocalTools
	var listeners []func()
	closeTools := func() {
		for _, close := range listeners {
			close()
		}
	}
	if withBrowser {
		url, token, closeListener, err := a.startPrivateTools(s, a.browserServer(s), func() bool {
			return a.browser.owner.GetUntracked() == s.ID
		})
		if err == nil {
			local.extension = a.localToolsExtension
			local.env = append(local.env, "PIDECK_V2_BROWSER_URL="+url, "PIDECK_V2_BROWSER_TOKEN="+token)
			listeners = append(listeners, closeListener)
		} else {
			a.cx.Post(func() { a.browser.err.Set(err.Error()); a.revokeBrowser() })
		}
	}
	if withOrchestration {
		url, token, closeListener, err := a.startPrivateTools(s, a.orchestrationServer(s), func() bool { return s.orchestrationID == "" })
		if err == nil {
			local.extension = a.localToolsExtension
			local.env = append(local.env, "PIDECK_V2_ORCHESTRATION_URL="+url, "PIDECK_V2_ORCHESTRATION_TOKEN="+token)
			listeners = append(listeners, closeListener)
		} else {
			a.logEvent("error", "orchestration", s.ID, "private tool listener: %s", err)
		}
	}
	if withTrajectory {
		local.extension = a.localToolsExtension
		local.env = append(local.env, "PIDECK_V2_TRACE=1")
	}
	c, err := startPi(s.Target, a.piPath(), s.WS, a.st.sessions, s.ID, sessionFile,
		func(ev piEvent) { a.onPiEventGeneration(s, generation, ev) },
		func(req uiRequest) { a.onPiUIGeneration(s, generation, req) },
		func(err error) { closeTools(); a.onPiExit(s, generation, err) }, local)
	started <- c
	if err != nil {
		closeTools()
		a.cx.Post(func() {
			if s.piGeneration.Load() == generation {
				a.failSession(s, err.Error())
			}
		})
		return
	}
	a.logEvent("info", "startup", s.ID, "pi 启动参数：%s", diagCommand(c.cmd.Path, c.cmd.Args[1:]))
	a.engineState(s, c, generation)
}

// engineState reads a started pi's state, transcript and options. It runs
// off the UI thread, for a process just spawned and for a warm one.
func (a *app) engineState(s *session, c *piClient, generation uint64) {
	if s.piGeneration.Load() != generation {
		return
	}
	a.cx.Post(func() {
		if s.piGeneration.Load() == generation {
			s.engine = c
			s.phase.Set(phaseReadingState)
		}
	})
	var state struct {
		Model         *modelInfo `json:"model"`
		ThinkingLevel string     `json:"thinkingLevel"`
		SessionFile   string     `json:"sessionFile"`
		SessionName   string     `json:"sessionName"`
		MessageCount  int        `json:"messageCount"`
		IsStreaming   bool       `json:"isStreaming"`
	}
	if err := c.call(map[string]any{"type": "get_state"}, &state, 40*time.Second); err != nil {
		c.stop()
		a.cx.Post(func() {
			if s.piGeneration.Load() == generation {
				a.failSession(s, "无法读取会话状态："+err.Error())
			}
		})
		return
	}
	a.cx.Post(func() {
		if s.piGeneration.Load() != generation || c.isClosed() {
			return
		}
		if s.deleting {
			a.engineReady(s, c, state.Model, state.ThinkingLevel, state.SessionFile, state.MessageCount, state.IsStreaming)
			return
		}
		a.initializeEngineModels(s, c, generation, state.Model, state.ThinkingLevel, state.MessageCount, func(model *modelInfo, thinking string) {
			a.engineReady(s, c, model, thinking, state.SessionFile, state.MessageCount, state.IsStreaming)
			if s.deleting {
				return
			}
			if state.MessageCount == 0 || s.histFile == state.MessageCount {
				s.phase.Set(phaseIdle)
				a.historyReady(s)
			} else {
				s.phase.Set(phaseReadingHistory)
				go a.fetchHistory(s, c)
			}
			a.ensureSessionModelOptions(s, false, false)
			go a.readEngineModelLists(s, c, generation, s.modelSelection.revision)
		})
	})
}

func (a *app) readEngineModelLists(s *session, c *piClient, generation, selection uint64) {
	var models struct {
		Models []modelInfo `json:"models"`
	}
	if s.Target.remote() {
		if err := c.call(map[string]any{"type": "get_available_models"}, &models, 40*time.Second); err == nil {
			a.cx.Post(func() {
				if s.engine == c && s.piGeneration.Load() == generation {
					s.models.Set(models.Models)
				}
			})
		}
	}
	var levels struct {
		Levels []string `json:"levels"`
	}
	if err := c.call(map[string]any{"type": "get_available_thinking_levels"}, &levels, 40*time.Second); err == nil {
		a.cx.Post(func() {
			if s.engine == c && s.piGeneration.Load() == generation && s.modelSelection.revision == selection {
				s.levels.Set(levels.Levels)
			}
		})
	}
}

// engineReady records the process after its initial model selection succeeds.
func (a *app) engineReady(s *session, c *piClient, model *modelInfo, thinking, file string, count int, streaming bool) {
	s.engine = c
	s.piStarting = nil
	s.starting = false
	s.File = file
	if file != "" {
		// A session file proves this install runs pi here, which is what
		// makes a spare worth booting for the next new session.
		a.warmOK = true
	}
	if s.resumeDeletion() {
		return
	}
	s.readySig.Set(true)
	if model != nil {
		s.model.Set(*model)
	}
	if thinking != "" {
		s.thinking.Set(thinking)
	}
	if streaming {
		s.status.Set(statusRunning)
		s.live = true
		a.resumePiTurn(s)
	} else if !s.busyNow() {
		s.status.Set(statusIdle)
	}
	a.startStats(s)
}

// historyReady lets a session's queued actions run, now that its transcript
// can be seen. The messages came from the file or from get_messages.
func (a *app) historyReady(s *session) {
	if s.deleting || a.byID[s.ID] != s {
		return
	}
	if !s.loaded.GetUntracked() && a.activeID.GetUntracked() == s.ID {
		a.animateNextLayout()
	}
	s.loaded.Set(true)
	// A file can paint before the handshake completes. Its history must not
	// release pending prompts until the process has answered get_state.
	if !s.readySig.GetUntracked() || s.modelSelection.busy || s.phase.GetUntracked() == phaseReadingHistory {
		return
	}
	if s.modelSelection.model || s.modelSelection.thinking {
		a.flushModelSelection(s)
		return
	}
	waiters := s.waiters
	s.waiters = nil
	for _, fn := range waiters {
		fn()
	}
	if a.activeID.GetUntracked() == s.ID && s.conversation.AtLatest() {
		s.conversation.JumpToLatest()
	}
}

// historyFromPi replaces the transcript with pi's copy, which is what a
// compacted session (whose file holds more than its context) needs.
func (a *app) historyFromPi(s *session, history []turn, items []todoItem) {
	if len(history) > 0 {
		// A cold send can still be preparing its prompt or waiting for pi.
		// It must survive replacement by pi's older history in either case.
		if s.pendingPrompt != nil || len(s.waiters) > 0 {
			for _, pending := range s.turns.GetUntracked() {
				if pending.running() {
					history = append(history, pending)
				}
			}
		}
		a.fillHistory(s, history, items, true)
		s.histFile = 0 // the screen is pi's copy now, not the file's
	}
	a.historyReady(s)
}

// fetchHistory asks pi for a transcript the file could not stand in for.
func (a *app) fetchHistory(s *session, c *piClient) {
	var msgs struct {
		Messages []piMessage `json:"messages"`
	}
	if err := c.call(map[string]any{"type": "get_messages"}, &msgs, 40*time.Second); err == nil {
		history, items := turnsFromMessages(msgs.Messages), todosFromMessages(msgs.Messages)
		a.cx.Post(func() {
			if s.engine != c {
				return
			}
			s.phase.Set(phaseIdle)
			a.publishHistoryPerf(s, msgs.Messages)
			a.historyFromPi(s, history, items)
		})
		return
	}
	a.cx.Post(func() {
		if s.engine == c {
			s.phase.Set(phaseIdle)
			a.historyReady(s)
		}
	})
}

// fillHistory shows a session's messages, keeping anything that arrived
// while they were loading.
func (a *app) fillHistory(s *session, history []turn, items []todoItem, replace bool) {
	if !replace {
		// A message can arrive from the phone before the history is in; it
		// stays after what the session already had.
		if pending := s.turns.GetUntracked(); len(pending) > 0 {
			history = append(history, pending...)
		}
	}
	s.turns.Set(history)
	if s.live {
		a.resumePiTurn(s)
	}
	if len(items) > 0 {
		s.todos.Set(items)
	}
}

// loadHistoryFromFile reads a cold transcript without requiring an agent.
func (a *app) loadHistoryFromFile(s *session) {
	if s == nil || s.File == "" || s.backend == "acp" || s.loaded.GetUntracked() || s.historyLoading {
		return
	}
	s.historyGeneration++
	generation := s.historyGeneration
	s.historyLoading = true
	file, target := s.File, s.Target
	go func() {
		var entry historyEntry
		var err error
		if target.remote() {
			entry, err = targetSessionHistory(target, file)
		} else {
			entry, err = sessionFileHistory(file)
		}
		msgs := entry.view
		history, items := turnsFromMessages(msgs), todosFromMessages(msgs)
		a.cx.Post(func() {
			if s.historyGeneration != generation || a.byID[s.ID] != s {
				return
			}
			s.historyLoading = false
			if s.loaded.GetUntracked() || s.File != file {
				return
			}
			if err != nil {
				s.loaded.Set(true)
				a.toast(ui.ToastError, "重新读取会话失败", err.Error())
				return
			}
			if a.activeID.GetUntracked() == s.ID {
				a.animateNextLayout()
			}
			if !s.readySig.GetUntracked() {
				// A choice made while the file was loading takes precedence.
				if !s.modelSelection.model && entry.model.ID != "" {
					s.model.Set(entry.model)
					s.levels.Set(nil)
				}
				if !s.modelSelection.thinking && entry.thinking != "" {
					s.thinking.Set(entry.thinking)
				}
				if !target.remote() {
					if options := a.modelOptions[s.WS]; options != nil {
						a.publishSessionModelOptions(s, options)
					}
				}
			}
			a.publishHistoryPerf(s, msgs)
			a.fillHistory(s, history, items, false)
			s.histFile = len(msgs)
			a.historyReady(s)
			if s.prewarmPending {
				a.scheduleSessionPrewarm(s)
			}
		})
	}()
}

// failSession ends a session that could not start.
func (a *app) failSession(s *session, why string) {
	a.logEvent("error", "session", s.ID, "会话启动失败：%s", why)
	s.starting = false
	s.phase.Set(phaseIdle)
	if s.backend != "acp" && s.engine != nil && s.engine.isClosed() {
		s.engine = nil
		s.piStarting = nil
		s.piGeneration.Add(1)
	}
	if s.resumeDeletion() {
		return
	}
	s.readySig.Set(false)
	s.runningSig.Set(false)
	s.status.Set(statusFailed)
	a.pauseFailedGoal(s)
	s.notice.Set(why)
	s.waiters = nil
	s.turns.Update(func(ts []turn) []turn {
		for i := len(ts) - 1; i >= 0; i-- {
			if ts[i].running() {
				ts[i].Status = chat.Failed
				ts[i].Err = why
				ts[i].End = a.cx.Now()
				break
			}
		}
		return ts
	})
	title := "pi 启动失败"
	if s.backend == "acp" {
		title = apptext.T("ACP 启动失败")
	}
	a.toast(ui.ToastError, title, why)
}

// onPiExit handles a process that ended; nil means it was asked to stop.
func (a *app) onPiExit(s *session, generation uint64, err error) {
	a.cx.Post(func() {
		if s.piGeneration.Load() != generation {
			return
		}
		if s.engine == nil {
			return
		}
		s.piGeneration.Add(1)
		s.historyGeneration++
		s.historyLoading = false
		runningID := ""
		for _, t := range s.turns.GetUntracked() {
			if t.running() {
				runningID = t.ID
			}
		}
		s.engine = nil
		s.piStarting = nil
		s.starting = false
		s.phase.Set(phaseIdle)
		a.cancelPiTurn(s)
		s.readySig.Set(false)
		s.waiters = nil
		if err == nil {
			s.status.Set(statusIdle)
			return
		}
		why := err.Error()
		s.status.Set(statusFailed)
		a.pauseFailedGoal(s)
		s.notice.Set("pi 进程退出了：" + why)
		s.turns.Update(func(ts []turn) []turn {
			for i := len(ts) - 1; i >= 0; i-- {
				if ts[i].ID == runningID {
					ts[i].Status = chat.Failed
					ts[i].Err = "pi 进程退出：" + why
					ts[i].End = a.cx.Now()
					break
				}
			}
			return ts
		})
		a.toast(ui.ToastError, "pi 进程退出", why)
	})
}

// startStats asks pi for the session's totals, when the engine is ready.
func (a *app) startStats(s *session) {
	if s != nil && s.backend == "acp" {
		return
	}
	c := s.engine
	if c == nil {
		return
	}
	var stats struct {
		UserMessages      int `json:"userMessages"`
		AssistantMessages int `json:"assistantMessages"`
		ToolCalls         int `json:"toolCalls"`
		Tokens            struct {
			Input      int `json:"input"`
			Output     int `json:"output"`
			CacheRead  int `json:"cacheRead"`
			CacheWrite int `json:"cacheWrite"`
			Total      int `json:"total"`
		} `json:"tokens"`
		Cost         float64 `json:"cost"`
		ContextUsage *struct {
			Tokens        int     `json:"tokens"`
			ContextWindow int     `json:"contextWindow"`
			Percent       float64 `json:"percent"`
		} `json:"contextUsage"`
	}
	go func() {
		if err := c.call(map[string]any{"type": "get_session_stats"}, &stats, 30*time.Second); err != nil {
			return
		}
		out := sessionStats{
			UserMessages: stats.UserMessages, AssistantMessages: stats.AssistantMessages, ToolCalls: stats.ToolCalls,
			Tokens: usageInfo{Input: stats.Tokens.Input, Output: stats.Tokens.Output, CacheRead: stats.Tokens.CacheRead,
				CacheWrite: stats.Tokens.CacheWrite, Total: stats.Tokens.Total, Cost: stats.Cost},
			Known: true,
		}
		if stats.ContextUsage != nil {
			out.ContextTokens = stats.ContextUsage.Tokens
			out.ContextWindow = stats.ContextUsage.ContextWindow
			out.ContextPercent = stats.ContextUsage.Percent
		}
		a.cx.Post(func() {
			if s.engine == c {
				s.stats.Set(out)
			}
		})
	}()
}
