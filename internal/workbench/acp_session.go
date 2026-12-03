//go:build !js && !android && !ios

package workbench

// ACP sessions: an external agent CLI in place of pi. Updates are
// projected into the same turns, steps and tool runs the transcript
// already draws, so the UI does not need a second timeline.

import (
	"fmt"
	"strings"
	"time"

	"example.com/pideck/internal/alerts"
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// clearACPPreset forgets a project's default ACP preset.
func (a *app) clearACPPreset(ws *workspace) {
	if ws == nil {
		return
	}
	ws.ACPPreset = ""
	a.saveProjects()
}

// ensureACPSession starts the agent when it is not running.
func (a *app) ensureACPSession(s *session) {
	if s == nil || s.backend != "acp" || s.nativeHistoryOnly() || s.deleting || s.agentStopping {
		return
	}
	if s.acp != nil || s.starting {
		return
	}
	if (s.nativeAgentSession() || s.acpPreset == codexNativeID) && s.orchestrationID == "" && !a.projectTrusted(a.workspaceOf(s.WS)) {
		return
	}
	s.starting = true
	s.agentClosed = false
	started := make(chan *acpClient, 1)
	s.acpStarting = started
	s.acpGeneration++
	s.phase.Set(phaseLaunching)
	s.status.Set(statusStarting)
	settings := s.codexLaunch
	if s.acpPreset == codexNativeID && a.st != nil {
		settings = codexLaunchSettingsWithPreferences(settings, a.st.config().ACPChoices[codexNativeID].Values)
	}
	savedID := s.acpSID
	if s.acpPreset == codexNativeID && !s.nativeAgentSession() && !hasSessionHistory(s) {
		savedID = ""
	}
	go a.startACPEngine(s, s.acpGeneration, s.acpPreset, savedID, s.WS, settings, started)
}

// resumeACPSession reattaches the agent behind an archived session when the
// user opens it. The transcript came from that CLI session, so reading it
// should not need a manual reconnect; a session whose agent the user closed,
// or one that never had an agent session, stays as it is.
func (a *app) resumeACPSession(s *session) {
	if s == nil || s.backend != "acp" || s.nativeHistoryOnly() || s.acpSID == "" || s.acp != nil || s.starting ||
		s.deleting || s.agentStopping || s.agentClosed {
		return
	}
	if s.nativeAgentSession() && (s.historyLoading || len(s.turns.GetUntracked()) > 0) {
		return
	}
	a.ensureACPSession(s)
}

// startACPEngine shakes hands and opens a session.
func (a *app) startACPEngine(s *session, generation uint64, presetID, savedID, cwd string, settings codexLaunchSettings, launched chan<- *acpClient) {
	started := time.Now()
	native := s.nativeAgentSession()
	setPhase := func(phase turnPhase) {
		a.cx.Post(func() {
			if s.acpGeneration == generation {
				s.phase.Set(phase)
			}
		})
	}
	fail := func(detail string) {
		a.cx.Post(func() {
			if s.acpGeneration == generation {
				s.acpStarting = nil
				a.failSession(s, detail)
			}
		})
	}
	preset := a.acpPresetByID(presetID)
	if preset == nil {
		launched <- nil
		fail(apptext.T("没有这个 ACP 预设"))
		return
	}
	a.logEvent("info", "acp", s.ID, "ACP 启动 %s：%s", preset.Name, diagCommand(preset.Command, preset.launchArgs()))
	args, env, servers, closeTools := a.externalAgentTools(s, generation, *preset)
	var codex *codexSession
	if presetID == codexNativeID {
		codex = &codexSession{settings: settings}
	}
	handle := acpHooks{
		protocol: func(method string, elapsed time.Duration, err error) { a.recordACPCall(s.ID, method, elapsed, err) },
		update: func(u acpUpdate) {
			a.recordACPUpdate(s.ID, u)
			a.cx.Post(func() {
				if s.acpGeneration == generation {
					a.applyACPUpdate(s, u)
				}
			})
		},
		permission: func(p acpPermission) string {
			a.logEvent("warn", "acp", s.ID, "ACP 权限请求")
			answer := a.askACPPermission(s, generation, p)
			a.logEvent("info", "acp", s.ID, "ACP 权限请求已响应")
			return answer
		},
		exit: func(err error) { closeTools(); a.cx.Post(func() { a.onACPExit(s, generation, err) }) },
	}
	// A handshaken spare skips the launch and the handshake; the session
	// only needs its session/new. A saved one may have died meanwhile.
	var c *acpClient
	if codex == nil && !s.Target.remote() {
		c = a.takeACPWarm(*preset, cwd)
	}
	if c != nil {
		c.setHooks(handle)
		launched <- c
	} else {
		var err error
		c, err = startExternalAgent(cwd, preset.Command, args, env, codex, handle)
		launched <- c
		if err != nil {
			closeTools()
			a.diagf("error", "ACP 启动失败 %s：%v", preset.Name, err)
			fail(apptext.T("启动 ACP 失败：%s", err.Error()))
			return
		}
		c.setHooks(handle)
		// A first npx run downloads the package before it answers, which
		// looks like nothing happening: say what the tab waits for.
		a.cx.AfterFunc(8*time.Second, func() {
			if s.acpGeneration != generation || !s.starting {
				return
			}
			s.notice.Set(apptext.T("正在启动 %s…", preset.Name))
		})
		setPhase(phaseConnectingACP)
		if _, err := c.initialize(); err != nil {
			c.stop()
			detail := acpStartDetail(err, c)
			a.diagf("error", "ACP 握手失败 %s（%s）：%s", preset.Name, time.Since(started).Round(time.Millisecond), detail)
			fail(apptext.T("ACP 握手失败：%s", detail))
			return
		}
	}
	if c.httpMCPSupported {
		c.mcpServers = servers
	} else if codex == nil {
		closeTools()
	}
	handshake := time.Since(started)
	sid := ""
	modes := acpModeState{}
	loaded := false
	var history []turn
	var loadErr error
	// Ask the agent for its kept session only when it said it keeps one:
	// an agent that never heard of session/load takes the whole timeout to
	// say so, and the tab would sit on 启动中 for a minute before starting.
	if savedID != "" && (c.loadSupported || c.resumeSupported) {
		setPhase(phaseReadingHistory)
		if native || codex != nil {
			modes, history, loadErr = c.loadNativeSession(savedID, cwd, handle)
		} else {
			modes, loadErr = c.loadSession(savedID, cwd)
		}
		if loadErr == nil {
			sid = savedID
			loaded = true
		}
	}
	if (native || (codex != nil && savedID != "")) && !loaded {
		detail := apptext.T("此 Agent 不支持恢复会话")
		if loadErr != nil {
			detail = loadErr.Error()
		}
		c.stop()
		fail(apptext.T("无法恢复原会话：%s", detail))
		return
	}
	if sid == "" {
		setPhase(phaseOpeningSession)
		var err error
		sid, modes, err = c.newSession(cwd)
		if err != nil {
			a.diagf("error", "ACP 建会话失败 %s：%v", preset.Name, err)
			c.stop()
			fail(apptext.T("ACP 建会话失败：%s", acpStartDetail(err, c)))
			return
		}
	}
	a.diagf("info", "ACP 就绪 %s：握手 %s，建会话 %s", preset.Name,
		handshake.Round(time.Millisecond), time.Since(started).Round(time.Millisecond))
	// The CLI only takes a permission mode at runtime, and a refused call
	// must not block the session.
	setPhase(phaseApplyingSettings)
	var notice string
	modes, notice = a.applyACPAccess(c, *preset, sid, modes)
	if !loaded && s.orchestrationID == "" {
		modes = a.restoreACPChoices(c, presetID, sid, modes, acpPinnedMode(modes, *preset))
	}
	a.cx.Post(func() {
		if s.acpGeneration != generation || s.backend != "acp" {
			go c.stop()
			return
		}
		if c.isClosed() {
			a.failSession(s, apptext.T("ACP 进程退出了"))
			return
		}
		s.acp = c
		s.acpStarting = nil
		s.acpSID = sid
		s.starting = false
		s.phase.Set(phaseIdle)
		if s.resumeDeletion() {
			return
		}
		s.acpModes.Set(modes.AvailableModes)
		s.acpMode.Set(modes.CurrentModeID)
		s.acpOptions.Set(modes.Options)
		s.acpOptionBusy.Set(false)
		if len(history) > 0 && (native && codex == nil || !hasSessionHistory(s)) {
			a.publishNativeHistory(s, history)
		}
		s.readySig.Set(true)
		if !s.busyNow() {
			s.status.Set(statusIdle)
		}
		s.notice.Set("")
		if savedID != "" && !loaded {
			a.toast(ui.ToastInfo, "ACP 会话未恢复", "Agent 未能恢复原会话，已创建新会话；本地记录仍可浏览，但不会自动成为 Agent 的上下文。")
		}
		if notice != "" {
			a.toast(ui.ToastInfo, "旁路权限", apptext.T(notice))
		}
		waiters := s.waiters
		s.waiters = nil
		for _, fn := range waiters {
			fn()
		}
	})
}

// acpStartDetail adds what the agent printed, so a failed start can be
// told from slow npm or a broken login without the log file.
func acpStartDetail(err error, c *acpClient) string {
	detail := err.Error()
	if stderr := c.stderrText(); stderr != "" && !strings.Contains(detail, stderr) {
		detail += " · " + stderr
	}
	return detail
}

// onACPExit tidies a session whose agent process ended.
func (a *app) onACPExit(s *session, generation uint64, err error) {
	if s == nil || s.acpGeneration != generation || s.acp == nil {
		return
	}
	s.acp = nil
	s.starting = false
	s.phase.Set(phaseIdle)
	s.readySig.Set(false)
	s.acpOptionBusy.Set(false)
	a.cancelAsks(s)
	if err != nil {
		s.status.Set(statusFailed)
		s.notice.Set(err.Error())
		a.diagf("error", "ACP process disconnected")
	} else {
		s.status.Set(statusIdle)
		s.notice.Set("")
	}
	if s.acpTurnID != "" {
		a.acpFinish(s, s.acpTurnID, "cancelled", err)
	}
}

// reconnectACP restarts the agent process.
func (a *app) reconnectACP(s *session) {
	if s == nil || s.backend != "acp" {
		return
	}
	a.askRestartAgent(s)
}

// acpPrompt sends one turn and waits for its stop reason.
func (a *app) acpPrompt(s *session, turnID, text string, images []remotewire.Image) {
	s.acpTurnID = turnID
	if s.acp == nil || s.acpSID == "" {
		a.acpFinish(s, turnID, "", fmt.Errorf("%s", apptext.T("ACP 连接没有就绪")))
		return
	}
	c, sid := s.acp, s.acpSID
	if len(images) > 0 && !c.imageSupported {
		a.acpFinish(s, turnID, "", fmt.Errorf("%s", apptext.T("这个 ACP 工具没有声明支持图片输入。")))
		return
	}
	autoCompact := acpShouldAutoCompact(s.acpPreset, s.stats.GetUntracked(), s.acpCommands.GetUntracked(),
		c.autoCompactPending.Load())
	if autoCompact {
		c.autoCompactPending.Store(false)
		s.phase.Set(phaseCompactingACP)
		s.notice.Set(apptext.T("压缩上下文"))
	}
	a.saveACPArchive(s)
	s.status.Set(statusRunning)
	s.runningSig.Set(true)
	a.armACPWatchdog(s, c, turnID)
	go func() {
		stop, err, _, _ := c.promptWithAutoCompact(sid, text, images, autoCompact, func(compactErr error, compacted bool) {
			a.cx.Post(func() {
				if s.acp == c && s.acpTurnID == turnID {
					s.phase.Set(phaseIdle)
					s.notice.Set("")
					if compacted {
						a.toast(ui.ToastSuccess, apptext.T("上下文已压缩"), "")
					}
					if compactErr != nil {
						a.toast(ui.ToastWarning, apptext.T("压缩失败"), compactErr.Error())
						stats := s.stats.GetUntracked()
						if acpContextAboveThreshold(stats.ContextTokens, stats.ContextWindow) {
							c.autoCompactPending.Store(true)
						}
					}
				}
			})
		})
		a.cx.Post(func() { a.acpFinish(s, turnID, stop, err) })
	}()
}

// acpFinish closes the turn.
func (a *app) acpFinish(s *session, turnID, stop string, err error) {
	if s.deleting || a.byID[s.ID] != s || s.acpTurnID != turnID {
		return
	}
	switch s.acpStopReason {
	case acpStopManual:
		stop, err = "cancelled", nil
	case acpStopTimeout:
		err = fmt.Errorf("%s", apptext.T("ACP 长时间没有输出，本轮已停止。"))
	}
	s.acpStopReason = acpStopNone
	a.cancelAsks(s)
	a.flushACP(s)
	s.acpTurnID = ""
	if !s.starting {
		s.phase.Set(phaseIdle)
	}
	s.runningSig.Set(false)
	s.turns.Update(func(ts []turn) []turn {
		for i := len(ts) - 1; i >= 0; i-- {
			if ts[i].ID != turnID {
				continue
			}
			for j := len(ts[i].Steps) - 1; j >= 0; j-- {
				if ts[i].Steps[j].Text != "" {
					ts[i].Final = ts[i].Steps[j].Text
					break
				}
			}
			switch {
			case err != nil:
				ts[i].Status = chat.Failed
				ts[i].Err = err.Error()
			case stop == "cancelled":
				ts[i].Status = chat.Cancelled
			default:
				ts[i].Status = chat.Completed
			}
			for j := range ts[i].Steps {
				for k := range ts[i].Steps[j].Tools {
					if ts[i].Steps[j].Tools[k].Status == chat.Running || ts[i].Steps[j].Tools[k].Status == chat.Waiting {
						ts[i].Steps[j].Tools[k].Status = ts[i].Status
					}
				}
			}
			ts[i].End = a.cx.Now()
			break
		}
		return ts
	})
	if err != nil {
		s.status.Set(statusFailed)
		s.notice.Set(err.Error())
	} else {
		s.status.Set(statusIdle)
		s.notice.Set("")
	}
	a.touch(s)
	a.saveACPArchive(s)
	switch {
	case err != nil:
		a.playAlert(alerts.KindError)
		a.notifyFeishu(s, "失败", err.Error())
	case stop == "cancelled":
		a.notifyFeishu(s, "已停止", "")
	default:
		a.playAlert(alerts.KindDone)
		a.notifyTurnDone(s)
		a.notifyFeishu(s, "完成", lastAnswer(s))
	}
	status := "completed"
	switch {
	case err != nil:
		status = "failed"
	case stop == "cancelled":
		status = "cancelled"
	}
	detail := ""
	if err != nil {
		detail = err.Error()
	}
	a.emit(eventTurnDone, appEvent{Session: s, Data: map[string]string{
		"status": status, "answer": lastAnswer(s), "error": detail,
	}})
}

// acpToolAction turns a tool kind into the transcript's verb.
func acpToolAction(kind string) string {
	switch kind {
	case "read":
		return "读取"
	case "edit":
		return "编辑"
	case "delete":
		return "删除"
	case "move":
		return "移动"
	case "search":
		return "搜索"
	case "execute":
		return "运行"
	case "think":
		return "思考"
	case "fetch":
		return "抓取"
	case "switch_mode":
		return "切换模式"
	}
	return ""
}

// acpToolRun projects a tool call into a tool run: its kind is the verb,
// its arguments the target. Fields the update leaves out stay empty, so
// merging keeps what the initial call said.
func acpToolRun(u acpUpdate, status chat.Status) toolRun {
	return acpToolRunWithPatch(toolRun{CallID: u.ToolID, Name: u.ToolName, Action: acpToolAction(u.ToolKind),
		Output: u.Text, Detail: acpToolDetail(u), Invocation: acpToolInvocation(u),
		filePaths: appendToolFilePaths(nil, u.Locations...), Status: status}, u.Patch)
}

// acpToolInvocation is a call's arguments unshortened, else the same
// fallback the header shows: what the hover hint and the opened body read.
func acpToolInvocation(u acpUpdate) string {
	if len(u.RawInput) > 0 {
		if text := toolInvocation(acpToolName(u), u.RawInput); text != "" {
			return text
		}
		if text := toolInvocation("", u.RawInput); text != "" {
			return text
		}
	}
	return acpToolDetail(u)
}

// acpToolDetail says what a call touched: the command, pattern or path in
// its arguments, else where it worked, else the agent's own title. Agents
// often title a call with nothing but the tool's name ("bash", "grep"), so
// the arguments come first; a call that sent none keeps its title.
func acpToolDetail(u acpUpdate) string {
	if len(u.RawInput) > 0 {
		if _, detail := toolSummary(acpToolName(u), u.RawInput); detail != "" {
			return detail
		}
		// A tool whose name the app does not know still says something in
		// its arguments: read the usual keys before giving up on them.
		if _, detail := toolSummary("", u.RawInput); detail != "" {
			return detail
		}
	}
	switch {
	case len(u.Locations) > 1:
		return fmt.Sprintf("%s 等 %d 个文件", u.Locations[0], len(u.Locations))
	case len(u.Locations) == 1:
		return u.Locations[0]
	default:
		return u.Title
	}
}

// acpToolName is the tool's programmatic name, else the name its kind
// stands for, so an update that only carries a kind still reads its
// arguments with the right fields.
func acpToolName(u acpUpdate) string {
	if name := strings.ToLower(strings.TrimSpace(u.ToolName)); name != "" {
		return name
	}
	switch u.ToolKind {
	case "execute":
		return "bash"
	case "read":
		return "read"
	case "edit":
		return "edit"
	case "delete":
		return "write"
	case "search":
		return "grep"
	case "fetch":
		return "fetch_content"
	}
	return ""
}

// updateACPTool adds a tool after any prose already received, or merges a
// later status update into the step where that call was first recorded.
func (a *app) updateACPTool(s *session, run toolRun, add bool) {
	now := a.cx.Now()
	s.turns.Update(func(ts []turn) []turn {
		for i := len(ts) - 1; i >= 0; i-- {
			if ts[i].ID != s.acpTurnID {
				continue
			}
			if !add {
				for j := len(ts[i].Steps) - 1; j >= 0; j-- {
					step := &ts[i].Steps[j]
					for k := range step.Tools {
						if step.Tools[k].CallID != run.CallID {
							continue
						}
						previous := step.Tools[k]
						if (previous.Status == chat.Running || previous.Status == chat.Waiting) &&
							run.Status != chat.Running && run.Status != chat.Waiting && !previous.Start.IsZero() && run.DurationMs <= 0 {
							run.DurationMs = max(0, now.Sub(previous.Start).Milliseconds())
						}
						step.Tools[k] = mergeRun(previous, run)
						return ts
					}
				}
				return ts
			}

			last := len(ts[i].Steps) - 1
			if last < 0 || ts[i].Steps[last].Text != "" {
				step := turnStep{ID: fmt.Sprintf("%s-s%d", ts[i].ID, len(ts[i].Steps))}
				ts[i].Steps = append(ts[i].Steps, step)
				last++
			}
			run.Start = now
			ts[i].Steps[last].Tools = append(ts[i].Steps[last].Tools, run)
			ts[i].Tools++
			return ts
		}
		return ts
	})
}

// flushACP publishes buffered text into the running turn's last step.
func (a *app) flushACP(s *session) {
	s.mu.Lock()
	text, think := s.acpText.String(), s.acpThink.String()
	s.acpText.Reset()
	s.acpThink.Reset()
	s.acpFlushDue = false
	s.mu.Unlock()
	if text == "" && think == "" {
		return
	}
	s.turns.Update(func(ts []turn) []turn {
		for i := len(ts) - 1; i >= 0; i-- {
			if ts[i].ID != s.acpTurnID {
				continue
			}
			if len(ts[i].Steps) == 0 {
				ts[i].Steps = append(ts[i].Steps, turnStep{ID: fmt.Sprintf("%s-s0", ts[i].ID)})
			}
			step := &ts[i].Steps[len(ts[i].Steps)-1]
			if text != "" && step.Text == "" {
				step.TextAt = len(step.Tools)
			}
			step.Text += text
			step.Thinking += think
			return ts
		}
		return ts
	})
}

// setACPMode switches the running agent to another operating mode.
func (a *app) setACPMode(s *session, modeID string) {
	if s == nil || s.acp == nil || s.acpSID == "" || modeID == "" || s.busyNow() || s.acpOptionBusy.GetUntracked() {
		return
	}
	s.acpModeOpen.Set(false)
	if s.acpMode.Get() == modeID {
		return
	}
	c, sid := s.acp, s.acpSID
	s.acpOptionBusy.Set(true)
	go func() {
		err := c.setMode(sid, modeID)
		a.cx.Post(func() {
			if s.acp != c {
				return
			}
			s.acpOptionBusy.Set(false)
			if err != nil {
				a.toast(ui.ToastError, "切换模式失败", err.Error())
				return
			}
			s.acpMode.Set(modeID)
			a.rememberACPPreference(s.acpPreset, func(p *acpPreference) { p.Mode = modeID })
		})
	}()
}

// acpPermissionAsk builds the permission card both hosts read: Options is
// the label list the phone answers with, Choices is what the desktop draws.
// A choice's value is the protocol's optionId, the id the agent accepts back.
func acpPermissionAsk(req acpPermission, id, title string) *extensionAsk {
	names := make([]string, 0, len(req.Options))
	choices := make([]askOption, 0, len(req.Options))
	for _, o := range req.Options {
		label := firstNonEmpty(o.Name, o.ID)
		names = append(names, label)
		choices = append(choices, askOption{Value: o.ID, Label: label})
	}
	return &extensionAsk{ID: id, Method: "select",
		Title: apptext.T("工具权限：%s", title), Message: apptext.T("允许这次工具调用吗？"),
		Options: names, Choices: choices}
}

// acpPermissionName names the tool a permission request is about. Agents
// often leave toolCall.title empty; the running turn's tool row already
// carries the action and target, which reads far better than a bare id.
func acpPermissionName(s *session, req acpPermission) string {
	if title := strings.TrimSpace(req.Title); title != "" {
		return title
	}
	if run, ok := acpToolRunOf(s, req.ToolID); ok {
		if name := strings.TrimSpace(run.Action + " " + run.Detail); name != "" {
			return name
		}
	}
	return apptext.T("工具调用")
}

// acpToolRunOf finds the tool row of the call the agent is asking about.
// The UI thread owns turns, so callers run it there.
func acpToolRunOf(s *session, callID string) (toolRun, bool) {
	if s == nil || callID == "" {
		return toolRun{}, false
	}
	turns := s.turns.GetUntracked()
	for i := len(turns) - 1; i >= 0; i-- {
		for j := len(turns[i].Steps) - 1; j >= 0; j-- {
			for k := range turns[i].Steps[j].Tools {
				if turns[i].Steps[j].Tools[k].CallID == callID {
					return turns[i].Steps[j].Tools[k], true
				}
			}
		}
	}
	return toolRun{}, false
}

// acpPermissionReplyOption maps an answer back to the option it means. The
// desktop replies with the optionId; the phone sends the label it showed.
func acpPermissionReplyOption(req acpPermission, reply string) (acpPermissionOption, bool) {
	for _, o := range req.Options {
		if o.ID == reply || o.Name == reply {
			return o, true
		}
	}
	return acpPermissionOption{}, false
}

// askACPPermission turns an agent's permission request into the app's
// select dialog and waits for the answer, on the agent's reader goroutine.
func (a *app) askACPPermission(s *session, generation uint64, req acpPermission) string {
	if len(req.Options) == 0 {
		return ""
	}
	key := req.Title
	if key == "" {
		key = req.ToolID
	}
	if decision := s.acpPermissionFor(key); decision != "" {
		if id := acpDecisionOption(req, decision); id != "" {
			return id
		}
	}
	answer := make(chan string, 1)
	ask := acpPermissionAsk(req, fmt.Sprintf("acp-%d-%d", generation, req.ID),
		firstNonEmpty(req.Title, apptext.T("工具调用")))
	ask.ACPReply = func(name string) {
		select {
		case answer <- name:
		default:
		}
	}
	a.cx.Post(func() {
		if s.acpGeneration != generation || s.acpTurnID == "" || (req.SessionID != "" && req.SessionID != s.acpSID) {
			ask.ACPReply("")
			return
		}
		ask.Title = apptext.T("工具权限：%s", acpPermissionName(s, req))
		a.enqueueAsk(s, ask)
	})
	defer a.cx.Post(func() { a.dropAsk(s, ask) })
	timer := time.NewTimer(2 * time.Minute)
	defer timer.Stop()
	select {
	case name := <-answer:
		if o, ok := acpPermissionReplyOption(req, name); ok {
			if decision := acpOptionDecision(o.Kind); decision != "" {
				s.acpRememberPermission(key, decision)
				a.cx.Post(func() { a.saveACPArchive(s) })
			}
			return o.ID
		}
		return ""
	case <-timer.C:
		return ""
	case <-req.Done:
		return ""
	}
}

// acpDecisionOption finds the option for a remembered decision.
func acpDecisionOption(req acpPermission, decision string) string {
	var kinds []string
	switch decision {
	case "allow":
		kinds = []string{"allow_always", "allow_once"}
	case "reject":
		kinds = []string{"reject_always", "reject_once"}
	}
	for _, kind := range kinds {
		for _, o := range req.Options {
			if o.Kind == kind {
				return o.ID
			}
		}
	}
	return ""
}

// acpOptionDecision is the decision a choice kind remembers, if any.
func acpOptionDecision(kind string) string {
	switch kind {
	case "allow_always":
		return "allow"
	case "reject_always":
		return "reject"
	}
	return ""
}

// acpPermissionFor reads a remembered decision.
func (s *session) acpPermissionFor(key string) string {
	if s == nil || key == "" {
		return ""
	}
	s.acpPermMu.Lock()
	defer s.acpPermMu.Unlock()
	return s.acpPerm[key]
}

// acpRememberPermission remembers an always decision.
func (s *session) acpRememberPermission(key, decision string) {
	if s == nil || key == "" || decision == "" {
		return
	}
	s.acpPermMu.Lock()
	defer s.acpPermMu.Unlock()
	if s.acpPerm == nil {
		s.acpPerm = map[string]string{}
	}
	s.acpPerm[key] = decision
}

// acpClearPermissions forgets every remembered decision.
func (s *session) acpClearPermissions() {
	if s == nil {
		return
	}
	s.acpPermMu.Lock()
	s.acpPerm = nil
	s.acpPermMu.Unlock()
}
