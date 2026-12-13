package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"

	"pideck/mobile/internal/app"
	"pideck/mobile/internal/client"
	"pideck/mobile/internal/model"
	"pideck/mobile/internal/transport"
)

const (
	credsAccount   = "pideck.session"
	stateEvery     = 3 * time.Second
	chatEvery      = 1200 * time.Millisecond
	requestTimeout = 15 * time.Second
	sendTimeout    = 30 * time.Second
)

// chatData is the open conversation: the last fetched list and its state.
type chatData struct {
	SessionID string
	Messages  []app.Message
	Loading   bool
	Err       string
	FetchedAt time.Time
}

// mobileApp is the screen-independent state of the client. Signals are
// written on the engine's goroutine; network work runs off it and posts
// its results back with cx.Post.
type mobileApp struct {
	cx     *core.Scope
	toasts *ui.Toaster

	loaded  *core.Signal[bool]
	creds   *core.Signal[*app.Credentials]
	revoked *core.Signal[bool]
	state   *core.Signal[app.State]
	health  *core.Signal[model.Health]
	chat    *core.Signal[chatData]
	active  *core.Signal[string]
	pairing *core.Signal[bool]
	busy    *core.Signal[string]

	ctx    context.Context
	cancel context.CancelFunc
	kickCh chan struct{}

	mu       sync.Mutex
	svc      app.Service
	credsVal *app.Credentials
	activeID string
	fg       bool
	stateAt  time.Time
	chatAt   time.Time
	healthVa model.Health
	inflight bool
}

func newApp(cx *core.Scope) *mobileApp {
	ctx, cancel := context.WithCancel(context.Background())
	a := &mobileApp{
		cx:      cx,
		toasts:  ui.NewToaster(cx),
		loaded:  core.NewSignal(cx, false),
		creds:   core.NewSignal[*app.Credentials](cx, nil),
		revoked: core.NewSignal(cx, false),
		state:   core.NewSignalFunc(cx, app.State{}, nil),
		health:  core.NewSignalFunc(cx, model.Health{}, nil),
		chat:    core.NewSignalFunc(cx, chatData{}, nil),
		active:  core.NewSignal(cx, ""),
		pairing: core.NewSignal(cx, false),
		busy:    core.NewSignal(cx, ""),
		ctx:     ctx,
		cancel:  cancel,
		kickCh:  make(chan struct{}, 1),
		fg:      true,
	}
	cx.Cleanup(cancel)
	return a
}

func (a *mobileApp) start() {
	go a.loadCreds()
	go a.loop()
	a.cx.Effect(func() {
		active := a.cx.Env().Lifecycle() == core.LifecycleActive
		a.mu.Lock()
		was := a.fg
		a.fg = active
		a.mu.Unlock()
		if active && !was {
			a.kick()
		}
	})
}

func (a *mobileApp) loadCreds() {
	creds, err := a.readCreds()
	a.cx.Post(func() {
		switch {
		case err != nil:
			a.loaded.Set(true)
			a.toast(ui.ToastWarning, "无法读取安全存储", err.Error())
		case creds != nil:
			a.install(creds, false)
		}
		a.loaded.Set(true)
	})
}

func (a *mobileApp) readCreds() (*app.Credentials, error) {
	raw, ok, err := a.cx.Secrets().Get(credsAccount)
	if err != nil || !ok {
		return nil, err
	}
	var c app.Credentials
	if err := json.Unmarshal([]byte(raw), &c); err != nil {
		return nil, err
	}
	if c.BaseURL == "" || c.Token == "" {
		return nil, nil
	}
	return &c, nil
}

func (a *mobileApp) saveCreds(c app.Credentials) {
	raw, err := json.Marshal(c)
	if err != nil {
		a.toast(ui.ToastError, "保存凭据失败", err.Error())
		return
	}
	go func() {
		if err := a.cx.Secrets().Set(credsAccount, string(raw)); err != nil {
			a.cx.Post(func() { a.toast(ui.ToastError, "安全存储写入失败", err.Error()) })
		}
	}()
}

// install activates a paired host. Call it on the engine's goroutine.
func (a *mobileApp) install(c *app.Credentials, persist bool) {
	a.mu.Lock()
	a.credsVal = c
	if a.svc != nil {
		_ = a.svc.Close()
	}
	a.svc = transport.New(*c)
	a.activeID = ""
	a.stateAt = time.Time{}
	a.chatAt = time.Time{}
	a.healthVa = model.Health{}
	a.healthVa.Start()
	h := a.healthVa
	a.mu.Unlock()

	a.creds.Set(c)
	a.revoked.Set(false)
	a.state.Set(app.State{})
	a.chat.Set(chatData{})
	a.active.Set("")
	a.health.Set(h)
	if persist {
		a.saveCreds(*c)
	}
	a.kick()
}

func (a *mobileApp) unbind() {
	a.mu.Lock()
	a.credsVal = nil
	a.activeID = ""
	if a.svc != nil {
		_ = a.svc.Close()
		a.svc = nil
	}
	a.healthVa = model.Health{}
	a.mu.Unlock()

	a.creds.Set(nil)
	a.revoked.Set(false)
	a.state.Set(app.State{})
	a.chat.Set(chatData{})
	a.active.Set("")
	a.health.Set(model.Health{})
	go func() {
		if err := a.cx.Secrets().Delete(credsAccount); err != nil && !errors.Is(err, core.ErrSecretsUnavailable) {
			a.cx.Post(func() { a.toast(ui.ToastWarning, "未能清除已保存的凭据", err.Error()) })
		}
	}()
}

func (a *mobileApp) service() app.Service {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.svc
}

func (a *mobileApp) credentials() *app.Credentials {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.credsVal
}

func (a *mobileApp) setForeground(fg bool) {
	a.mu.Lock()
	a.fg = fg
	a.mu.Unlock()
	if fg {
		a.kick()
	}
}

func (a *mobileApp) kick() {
	select {
	case a.kickCh <- struct{}{}:
	default:
	}
}

func (a *mobileApp) loop() {
	ticker := time.NewTicker(400 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-a.ctx.Done():
			return
		case <-a.kickCh:
		case <-ticker.C:
		}
		a.tick()
	}
}

func (a *mobileApp) tick() {
	a.mu.Lock()
	svc, fg, active := a.svc, a.fg, a.activeID
	if svc == nil || !fg || a.inflight {
		a.mu.Unlock()
		return
	}
	now := time.Now()
	h := a.healthVa
	dueState := now.Sub(a.stateAt) >= stateEvery
	dueChat := active != "" && now.Sub(a.chatAt) >= chatEvery
	a.mu.Unlock()

	if h.Phase == model.PhaseUnauthorized {
		return
	}
	if h.Waiting(now) > 0 || (!dueState && !dueChat) {
		return
	}

	a.mu.Lock()
	a.inflight = true
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		a.inflight = false
		a.mu.Unlock()
	}()

	if dueState {
		a.pullState(svc)
		return
	}
	a.pullChat(svc, active)
}

func (a *mobileApp) pullState(svc app.Service) {
	ctx, cancel := context.WithTimeout(a.ctx, requestTimeout)
	st, err := svc.State(ctx)
	cancel()
	a.cx.Post(func() {
		a.mu.Lock()
		a.stateAt = time.Now()
		a.mu.Unlock()
		if err != nil {
			a.noteFailure(err)
			return
		}
		a.state.Set(st)
		a.noteSuccess()
	})
}

func (a *mobileApp) pullChat(svc app.Service, sessionID string) {
	ctx, cancel := context.WithTimeout(a.ctx, requestTimeout)
	msgs, err := svc.Messages(ctx, sessionID)
	cancel()
	a.cx.Post(func() {
		a.mu.Lock()
		a.chatAt = time.Now()
		a.mu.Unlock()
		if cur := a.active.Get(); cur != sessionID {
			return
		}
		if err != nil {
			a.noteFailure(err)
			cur := a.chat.Get()
			if cur.SessionID == sessionID {
				cur.Err = friendly(err)
				cur.Loading = false
				a.chat.Set(cur)
			}
			return
		}
		a.chat.Set(chatData{SessionID: sessionID, Messages: msgs, FetchedAt: time.Now()})
		a.noteSuccess()
	})
}

func (a *mobileApp) noteSuccess() {
	a.mu.Lock()
	changed := a.healthVa.Phase != model.PhaseOnline || a.healthVa.Failures != 0
	a.healthVa.Succeeded()
	h := a.healthVa
	a.mu.Unlock()
	if changed {
		a.health.Set(h)
		a.revoked.Set(false)
	}
}

func (a *mobileApp) noteFailure(err error) {
	a.mu.Lock()
	offline := !a.fg
	a.healthVa.Failed(model.Classify(err, offline), time.Now())
	h := a.healthVa
	a.mu.Unlock()
	a.health.Set(h)
	if h.Phase == model.PhaseUnauthorized {
		a.revoked.Set(true)
	}
}

func (a *mobileApp) openSession(id string) {
	a.mu.Lock()
	a.activeID = id
	a.chatAt = time.Time{}
	a.mu.Unlock()
	a.active.Set(id)
	cur := a.chat.Get()
	if cur.SessionID != id {
		a.chat.Set(chatData{SessionID: id, Loading: true})
	}
	a.kick()
}

func (a *mobileApp) closeSession(id string) {
	a.mu.Lock()
	if a.activeID == id {
		a.activeID = ""
	}
	a.mu.Unlock()
	if a.active.Get() == id {
		a.active.Set("")
	}
}

// withBusy runs fn off the engine's goroutine under one busy key, then
// refreshes. done and errors are delivered on the engine's goroutine.
func (a *mobileApp) withBusy(key string, timeout time.Duration, fn func(context.Context, app.Service) error, done func(error)) {
	svc := a.service()
	if svc == nil {
		a.toast(ui.ToastWarning, "尚未连接", "请先在连接页配对 PiDeck 宿主")
		return
	}
	a.busy.Set(key)
	go func() {
		ctx, cancel := context.WithTimeout(a.ctx, timeout)
		err := fn(ctx, svc)
		cancel()
		a.cx.Post(func() {
			a.busy.Set("")
			if done != nil {
				done(err)
			}
			if err != nil {
				a.fail(err)
				a.noteFailure(err)
				return
			}
			a.kick()
		})
	}()
}

func (a *mobileApp) fail(err error) {
	if err == nil {
		return
	}
	title := "操作未完成"
	switch {
	case errors.Is(err, app.ErrRevoked):
		title = "连接已失效"
	case errors.Is(err, context.DeadlineExceeded):
		title = "请求超时"
	case errors.Is(err, app.ErrNotPaired):
		title = "尚未配对"
	}
	a.toast(ui.ToastError, title, friendly(err))
}

func friendly(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	msg = strings.TrimPrefix(msg, "pideck: ")
	for _, needle := range []string{"connection refused", "no such host", "network is unreachable", "i/o timeout", "EOF", "connection reset"} {
		if strings.Contains(msg, needle) {
			return "无法连接桌面：请确认地址、网络和 Tailscale 状态"
		}
	}
	return msg
}

func (a *mobileApp) toast(t ui.ToastType, title, desc string) {
	a.toasts.Show(ui.ToastContent{Type: t, Title: title, Description: desc})
}

// pair pairs with the host from either a pasted invite or an address and
// a short code. Everything happens off the engine's goroutine.
func (a *mobileApp) pair(raw, entry, code string) {
	if a.pairing.Get() {
		return
	}
	var base string
	var short string
	var err error
	raw = strings.TrimSpace(raw)
	if raw != "" {
		base, short, err = client.ParseInvite(raw)
	} else {
		entry = strings.TrimSpace(entry)
		if entry != "" && !strings.Contains(entry, "://") {
			entry = "https://" + entry
		}
		base, short, err = client.ParseInvite(entry + " " + strings.TrimSpace(code))
	}
	if err != nil {
		a.toast(ui.ToastWarning, "连接信息不完整", "需要 https 地址和 8 位数字短码")
		return
	}
	device := "PiDeck Mobile"
	if name := strings.TrimSpace(a.cx.Env().DeviceName()); name != "" {
		device = name
	}
	a.pairing.Set(true)
	go func() {
		ctx, cancel := context.WithTimeout(a.ctx, sendTimeout)
		creds, err := transport.Pair(ctx, base, short, device)
		cancel()
		a.cx.Post(func() {
			a.pairing.Set(false)
			if err != nil {
				a.fail(err)
				return
			}
			a.install(&creds, true)
			a.toast(ui.ToastSuccess, "已连接 "+creds.HostName, "配对成功，无需再次输入短码")
		})
	}()
}

func (a *mobileApp) revoke() {
	creds := a.credentials()
	if creds == nil {
		return
	}
	withBusyOf(a, "revoke", func(ctx context.Context, svc app.Service) error {
		return svc.RevokeDevice(ctx)
	}, func(err error) {
		if err != nil {
			a.toast(ui.ToastError, "撤销失败", friendly(err))
		} else {
			a.toast(ui.ToastSuccess, "已撤销本机", "下一次请求需要重新配对")
		}
	})
}

func withBusyOf(a *mobileApp, key string, fn func(context.Context, app.Service) error, done func(error)) {
	a.withBusy(key, requestTimeout, fn, done)
}

func (a *mobileApp) findSession(st app.State, id string) *app.Session {
	for i := range st.Sessions {
		if st.Sessions[i].ID == id {
			return &st.Sessions[i]
		}
	}
	return nil
}

func (a *mobileApp) target(sessionID string) app.Target {
	t := app.Target{SessionID: sessionID}
	for _, r := range a.state.Get().Runtimes {
		if r.SessionID == sessionID {
			t.AgentID = r.AgentID
			t.RuntimeGeneration = r.RuntimeGeneration
			break
		}
	}
	return t
}

func (a *mobileApp) projectName(id string) string {
	for _, p := range a.state.Get().Projects {
		if p.ID == id {
			return p.Name
		}
	}
	return ""
}

func (a *mobileApp) projectPath(id string) string {
	for _, p := range a.state.Get().Projects {
		if p.ID == id {
			return p.Path
		}
	}
	return ""
}

func (a *mobileApp) send(sessionID, text string, clear func()) {
	text = strings.TrimSpace(text)
	if text == "" {
		return
	}
	if clear != nil {
		clear()
	}
	target := a.target(sessionID)
	key := "send:" + sessionID
	a.withBusy(key, sendTimeout, func(ctx context.Context, svc app.Service) error {
		err := svc.SendPrompt(ctx, app.SendInput{Target: target, Prompt: text})
		return err
	}, func(err error) {
		if err != nil {
			return
		}
		a.optimisticUser(sessionID, text)
		a.mu.Lock()
		a.chatAt = time.Time{}
		a.mu.Unlock()
		a.kick()
	})
}

func (a *mobileApp) optimisticUser(sessionID, text string) {
	cur := a.chat.Get()
	if cur.SessionID != sessionID {
		return
	}
	cur.Messages = append(cur.Messages, app.Message{
		ID:        fmt.Sprintf("local-%d", time.Now().UnixNano()),
		Role:      "user",
		Text:      text,
		CreatedAt: time.Now(),
	})
	a.chat.Set(cur)
}

func (a *mobileApp) abort(sessionID string) {
	target := a.target(sessionID)
	a.withBusy("abort:"+sessionID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		return svc.Abort(ctx, target)
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastInfo, "已请求中止", "任务会在当前工具结束后停下")
		}
	})
}

func (a *mobileApp) restart(sessionID string) {
	target := a.target(sessionID)
	a.withBusy("restart:"+sessionID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		return svc.Restart(ctx, target)
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "会话已重启", "运行时重新启动，历史保留")
		}
	})
}

func (a *mobileApp) compact(sessionID string) {
	target := a.target(sessionID)
	a.withBusy("compact:"+sessionID, sendTimeout, func(ctx context.Context, svc app.Service) error {
		return svc.Compact(ctx, target, "")
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "已请求压缩上下文", "")
		}
	})
}

func (a *mobileApp) answerApproval(ap app.Approval, value string) {
	a.withBusy("approve:"+ap.RequestID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		return svc.Respond(ctx, ap.SessionID, ap, value)
	}, nil)
}

func (a *mobileApp) renameSession(sessionID, title string) {
	title = strings.TrimSpace(title)
	if title == "" {
		return
	}
	a.withBusy("rename:"+sessionID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		return svc.UpdateSession(ctx, sessionID, app.SessionPatch{Title: &title})
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "已重命名", title)
		}
	})
}

func (a *mobileApp) deleteSession(sessionID string, done func(error)) {
	a.withBusy("delete:"+sessionID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		return svc.DeleteSession(ctx, sessionID)
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "会话已删除", "")
		}
		if done != nil {
			done(err)
		}
	})
}

func (a *mobileApp) archiveSession(sessionID string) {
	a.withBusy("archive:"+sessionID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		return svc.ArchiveSession(ctx, sessionID)
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "已归档会话", "在“会话 → 已归档”里可以恢复")
		}
	})
}

func (a *mobileApp) fetchArchived(reply func([]app.ArchivedSession, error)) {
	svc := a.service()
	if svc == nil {
		reply(nil, app.ErrNotPaired)
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(a.ctx, requestTimeout)
		list, err := svc.Archived(ctx)
		cancel()
		a.cx.Post(func() { reply(list, err) })
	}()
}

func (a *mobileApp) restoreArchived(archiveID string, done func(error)) {
	a.withBusy("restore:"+archiveID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		return svc.RestoreArchived(ctx, archiveID)
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "已恢复会话", "它回到了原来的项目")
		}
		if done != nil {
			done(err)
		}
	})
}

func (a *mobileApp) copySession(sessionID string) {
	a.withBusy("copy:"+sessionID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		_, err := svc.CopySession(ctx, sessionID)
		return err
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "已复制会话", "新会话出现在列表顶部")
		}
	})
}

func (a *mobileApp) createSession(projectID, title, agentID string, done func(string, error)) {
	a.withBusy("create:"+projectID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		id, err := svc.CreateSession(ctx, app.CreateSessionInput{ProjectID: projectID, Title: title, AgentID: agentID})
		if err == nil && done != nil {
			a.cx.Post(func() { done(id.ID, nil) })
		}
		return err
	}, func(err error) {
		if err != nil && done != nil {
			done("", err)
		}
	})
}

func (a *mobileApp) fetchModels(sessionID string, reply func([]app.ModelGroup, error)) {
	svc := a.service()
	if svc == nil {
		reply(nil, app.ErrNotPaired)
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(a.ctx, requestTimeout)
		groups, err := svc.Models(ctx, sessionID)
		cancel()
		a.cx.Post(func() { reply(groups, err) })
	}()
}

func (a *mobileApp) fetchAgents(reply func([]app.AgentPreset, error)) {
	svc := a.service()
	if svc == nil {
		reply(nil, app.ErrNotPaired)
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(a.ctx, requestTimeout)
		agents, err := svc.Agents(ctx)
		cancel()
		a.cx.Post(func() { reply(agents, err) })
	}()
}

func (a *mobileApp) saveAgent(id string, patch app.AgentPatch, done func(app.AgentPreset, error)) {
	a.withBusy("agent:"+id, requestTimeout, func(ctx context.Context, svc app.Service) error {
		var agent app.AgentPreset
		var err error
		if id == "" {
			agent, err = svc.CreateAgent(ctx, patch)
		} else {
			agent, err = svc.UpdateAgent(ctx, id, patch)
		}
		if err == nil && done != nil {
			a.cx.Post(func() { done(agent, nil) })
		}
		return err
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "Agent 已保存", patch.Name)
		} else if done != nil {
			done(app.AgentPreset{}, err)
		}
	})
}

func (a *mobileApp) deleteAgent(id string, done func(error)) {
	a.withBusy("agent-delete:"+id, requestTimeout, func(ctx context.Context, svc app.Service) error {
		return svc.DeleteAgent(ctx, id)
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "Agent 已删除", "")
		}
		if done != nil {
			done(err)
		}
	})
}

// revokeDevice asks the desktop to delete this pairing. The desktop answers
// after the token stops working, so the local credential is cleared too.
func (a *mobileApp) revokeDevice() {
	a.withBusy("revoke", requestTimeout, func(ctx context.Context, svc app.Service) error {
		return svc.RevokeDevice(ctx)
	}, func(err error) {
		if err == nil {
			a.unbind()
			a.toast(ui.ToastSuccess, "已撤销这台设备", "桌面上不再保留本机凭据")
		}
	})
}

// applyModel sets the model on a live runtime, else on the stored record.
func (a *mobileApp) applyModel(sessionID string, m app.ModelOption) {
	target := a.target(sessionID)
	live := a.isLive(sessionID)
	a.withBusy("model:"+sessionID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		if live {
			return svc.SetModel(ctx, target, m.Provider, m.ID, m.Name)
		}
		return svc.UpdateSession(ctx, sessionID, app.SessionPatch{Model: &m})
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "模型已切换", m.Name)
		}
	})
}

func (a *mobileApp) applyThinking(sessionID, level string) {
	target := a.target(sessionID)
	live := a.isLive(sessionID)
	a.withBusy("thinking:"+sessionID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		if live {
			return svc.SetThinking(ctx, target, level)
		}
		return svc.UpdateSession(ctx, sessionID, app.SessionPatch{Thinking: &level})
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "思考级别已更新", model.ThinkingLabel(level))
		}
	})
}

func (a *mobileApp) applyPermission(sessionID, preset string) {
	target := a.target(sessionID)
	live := a.isLive(sessionID)
	a.withBusy("permission:"+sessionID, requestTimeout, func(ctx context.Context, svc app.Service) error {
		if live {
			return svc.SetPermission(ctx, target, preset)
		}
		return svc.UpdateSession(ctx, sessionID, app.SessionPatch{Permission: &preset})
	}, func(err error) {
		if err == nil {
			a.toast(ui.ToastSuccess, "权限模式已更新", model.PermissionLabel(preset))
		}
	})
}

func (a *mobileApp) isLive(sessionID string) bool {
	for _, r := range a.state.Get().Runtimes {
		if r.SessionID == sessionID {
			return true
		}
	}
	return false
}
