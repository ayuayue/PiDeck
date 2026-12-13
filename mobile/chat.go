package main

import (
	"strings"
	"time"

	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"

	"pideck/mobile/internal/app"
	"pideck/mobile/internal/model"
)

// thinkingChoices are the levels pi accepts.
var thinkingChoices = []struct{ id, label string }{
	{"off", "不思考"}, {"minimal", "极少"}, {"low", "低"}, {"medium", "中"}, {"high", "高"}, {"xhigh", "极高"}, {"max", "最大"},
}

// permissionChoices are the DSH/ACP presets.
var permissionChoices = []struct{ id, label string }{
	{"read-only", "只读"}, {"workspace-write", "工作区可写"}, {"danger-full-access", "完全访问"},
}

func (a *mobileApp) chatPage(cx *core.Scope, nav *base.Nav[route], id string) base.NavPage {
	draft := core.NewSignal(cx, "")
	panel := core.NewSignal(cx, "")
	menu := core.NewSignal(cx, false)
	renameOpen := core.NewSignal(cx, false)
	renameTitle := core.NewSignal(cx, "")
	deleteOpen := core.NewSignal(cx, false)
	models := core.NewSignalFunc(cx, []app.ModelGroup(nil), nil)
	modelErr := core.NewSignal(cx, "")
	agents := core.NewSignalFunc(cx, []app.AgentPreset(nil), nil)
	conv := chat.NewConversationState(cx)

	cx.Effect(func() { a.openSession(id) })
	cx.Cleanup(func() { a.closeSession(id) })

	session := func() *app.Session { return a.findSession(a.state.Get(), id) }
	titleFunc := func() string {
		if s := session(); s != nil {
			return model.TitleOr(s.Title)
		}
		return "会话"
	}

	send := func() {
		text := strings.TrimSpace(draft.Get())
		if text == "" {
			return
		}
		a.send(id, text, draft)
	}

	openPanel := func(kind string) {
		panel.Set(kind)
		if kind == "model" && len(models.Get()) == 0 {
			models.Set(nil)
			a.fetchModels(id, func(groups []app.ModelGroup, err error) {
				if err != nil {
					modelErr.Set(friendly(err))
					return
				}
				modelErr.Set("")
				models.Set(groups)
			})
		}
		if kind == "agent" && len(agents.Get()) == 0 {
			a.fetchAgents(func(list []app.AgentPreset, err error) {
				if err == nil {
					agents.Set(list)
				}
			})
		}
	}

	transcript := core.Dynamic(func(cx *core.Scope) core.Node {
		cd := a.chat.Get()
		if cd.SessionID != id {
			return core.View{Style: core.Style{Padding: core.All(20), AlignItems: core.AlignCenter}, Children: []core.Node{ui.Spinner{Size: 18}}}
		}
		if cd.Loading && len(cd.Messages) == 0 {
			return core.View{Style: core.Style{Padding: core.All(24), AlignItems: core.AlignCenter, Gap: 10}, Children: []core.Node{ui.Spinner{Size: 18}, muted(cx, "正在载入会话…")}}
		}
		if cd.Err != "" && len(cd.Messages) == 0 {
			return core.View{Style: core.Style{Padding: core.All(6)}, Children: []core.Node{emptyState(cx, "没能读到会话", cd.Err, ui.Button{Text: "重试", Variant: ui.ButtonOutline, OnPress: func() { a.kick() }})}}
		}
		if len(cd.Messages) == 0 {
			return core.View{Style: core.Style{Padding: core.All(6)}, Children: []core.Node{emptyState(cx, "还没有消息", "在下面输入第一条消息，开始这个会话。", nil)}}
		}
		turns := make([]core.Node, 0, len(cd.Messages)+1)
		if cd.HasOlder || cd.Earlier {
			if cd.Earlier {
				turns = append(turns, core.View{Style: core.Style{Padding: core.All(10), AlignItems: core.AlignCenter}, Children: []core.Node{ui.Spinner{Size: 16}}})
			} else {
				turns = append(turns, ui.Button{Text: "加载更早消息", Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { a.loadEarlier(id) }})
			}
		}
		for _, m := range cd.Messages {
			turns = append(turns, a.messageView(cx, conv, m))
		}
		return core.View{Style: core.Style{Gap: 18, Padding: core.All(2)}, Children: turns}
	})

	composer := chat.Composer{
		Draft: draft.Get, OnDraftChange: draft.Set,
		Label: "消息", Placeholder: "输入消息，斜杠看命令", SendLabel: "发送", StopLabel: "中止",
		Running: func() bool {
			s := session()
			return s != nil && s.Running
		},
		OnSend: send,
		OnStop: func() { a.abort(id) },
		Accessory: chat.View(core.Dynamic(func(cx *core.Scope) core.Node {
			s := session()
			modelName, thinking, perm, backend := "模型", "思考", "权限", "Pi"
			if s != nil {
				if s.ModelID != "" {
					modelName = model.ShortModel(s.ModelID)
				}
				thinking = model.ThinkingLabel(s.Thinking)
				perm = model.PermissionLabel(s.Permission)
				backend = model.BackendLabel(s.Backend)
			}
			label := func(icon func() *core.SVG, text, accessible string, onPress func()) core.Node {
				return ui.IconButton{Icon: icon, Label: accessible + "：" + text, OnPress: onPress}
			}
			return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 4, MinWidth: core.Pt(0), FlexShrink: core.Shrink(1)}, Children: []core.Node{
				ui.Button{Text: modelName, Icon: lucide.Cpu, Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { openPanel("model") }},
				label(lucide.Brain, thinking, "思考", func() { openPanel("thinking") }),
				label(lucide.ShieldOff, perm, "权限", func() { openPanel("permission") }),
				label(lucide.Sparkles, backend, "Agent", func() { openPanel("agent") }),
			}}
		})),
	}

	approvals := core.Dynamic(func(cx *core.Scope) core.Node {
		st := a.state.Get()
		var cards []core.Node
		for _, ap := range st.Approvals {
			if ap.SessionID != id {
				continue
			}
			cards = append(cards, a.approvalCard(cx, ap))
		}
		if len(cards) == 0 {
			return core.View{}
		}
		return core.View{Style: core.Style{Gap: 8, Padding: core.Edges{Bottom: 8}}, Children: cards}
	})

	floating := chat.FloatingConversation{
		State:     conv,
		Children:  []core.Node{transcript},
		Composer:  []core.Node{approvals, composer},
		JumpLabel: "回到最新",
	}

	page := core.Stack{Style: core.Style{FlexGrow: 1}, Children: []core.Node{
		core.View{Style: core.Style{FlexGrow: 1, Padding: core.Edges{Top: 46}, PaddingEnv: core.EnvEdges{Top: core.EnvSafeArea}}, Children: []core.Node{floating}},
		a.panelSheet(cx, panel, models, modelErr, agents, session, func(agentID string) {
			s := session()
			if s == nil || agentID == "" || s.AgentID == agentID {
				panel.Set("")
				return
			}
			projectID := s.ProjectID
			panel.Set("")
			a.useAgent(projectID, agentID, func(newID string, err error) {
				if err != nil {
					a.fail(err)
					return
				}
				nav.Replace(route{kind: rChat, id: newID})
			})
		}),
		a.menuSheet(cx, menu, id, session, nav, func() {
			if s := session(); s != nil {
				renameTitle.Set(model.TitleOr(s.Title))
			}
			menu.Set(false)
			renameOpen.Set(true)
		}, func() {
			menu.Set(false)
			deleteOpen.Set(true)
		}),
		a.renameSheet(cx, renameOpen, renameTitle, func(title string) {
			a.renameSession(id, title)
		}),
		a.confirmSheet(cx, deleteOpen, "删除会话", "删除后无法恢复。正在运行的任务会先被中止。", "删除", func() {
			a.deleteSession(id, func(err error) {
				if err == nil {
					nav.Pop(1)
				}
			})
		}),
	}}

	header := ui.NavHeader{TitleFunc: titleFunc, OnBack: func() { nav.Pop(1) }, BackLabel: "返回",
		Trailing: []core.Node{
			core.Dynamic(func(cx *core.Scope) core.Node { return a.statusChip(cx) }),
			ui.IconButton{Icon: lucide.Ellipsis, Label: "会话操作", OnPress: func() { menu.Set(true) }},
		}}
	return ui.NavPage(cx, base.NavPage{Children: []core.Node{page}}, header)
}

// messageView renders one message: a user bubble or an agent turn.
func (a *mobileApp) messageView(cx *core.Scope, conv *chat.ConversationState, m app.Message) core.Node {
	c := ui.ColorsOf(cx)
	text := strings.TrimSpace(m.Text)
	if strings.EqualFold(m.Role, "user") {
		children := []core.Node{}
		if text != "" {
			children = append(children, proseView(cx, text))
		}
		children = append(children, messageImages(cx, m)...)
		return chat.Bubble{Children: children}
	}

	status := chat.Completed
	if m.Pending {
		status = chat.Running
	}
	if m.Error != "" {
		status = chat.Failed
	}

	steps := make([]chat.Step, 0, 1)
	if len(m.Tools) > 0 {
		acts := make([]chat.Activity, 0, len(m.Tools))
		for i, t := range m.Tools {
			t := t
			act := chat.Activity{ID: m.ID + "-tool-" + itoa(i), Action: t.Name, Detail: model.Collapse(t.Detail, 60)}
			if t.IsError {
				act.Status = chat.Failed
			}
			out := firstNonEmpty(t.Output, t.Detail)
			if out != "" {
				act.Content = chat.View(func(cx *core.Scope) core.Node { return codeView(cx, out) })
				act.Mono = true
			}
			acts = append(acts, act)
		}
		steps = append(steps, chat.Step{ID: m.ID + "-step", Title: toolTitle(m.Tools), Activities: acts})
	}

	final := strings.TrimSpace(m.Text)
	return chat.Turn{
		Summary:      func() string { return "工具调用 " + itoa(len(m.Tools)) + " 次" },
		Status:       func() chat.Status { return status },
		Conversation: conv,
		Steps:        func() []chat.Step { return steps },
		Final:        chat.View(func(cx *core.Scope) core.Node { return proseView(cx, final) }),
		HasFinal:     func() bool { return final != "" },
		Reasoning: chat.View(func(cx *core.Scope) core.Node {
			thinking := strings.TrimSpace(m.Thinking)
			if thinking == "" {
				return core.View{}
			}
			return chat.Reasoning{Text: func() string { return thinking }, Status: func() chat.Status { return status },
				Label: func() string { return "思考中" }, Summary: func() string { return "思考过程" }}
		}),
		Footer: chat.View(func(cx *core.Scope) core.Node {
			if m.Error == "" {
				return core.View{}
			}
			return core.View{Style: core.Style{Padding: core.All(10), Background: c.Surface(), BorderWidth: 1, BorderColor: c.Danger(), CornerRadius: core.Points(10)}, Children: []core.Node{
				ui.Text(m.Error, 12, ui.Regular, c.Danger),
			}}
		}),
		Actions: chat.View(func(cx *core.Scope) core.Node {
			if final == "" {
				return core.View{}
			}
			return ui.Button{Text: "复制", Icon: lucide.Copy, Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() {
				a.cx.SetClipboard(final)
				a.toast(ui.ToastSuccess, "已复制", "")
			}}
		}),
		ShowActions: func() bool { return final != "" },
	}
}

func proseView(cx *core.Scope, text string) core.Node {
	c := ui.ColorsOf(cx)
	blocks := model.Blocks(text)
	children := make([]core.Node, 0, len(blocks))
	for _, b := range blocks {
		if b.Code {
			children = append(children, codeView(cx, b.Text))
			continue
		}
		t := ui.Text(b.Text, 14, ui.Regular, c.Text)
		t.Selectable = core.SelectableOn
		children = append(children, t)
	}
	return core.View{Style: core.Style{Gap: 8, MinWidth: core.Pt(0)}, Children: children}
}

func toolTitle(tools []app.Tool) string {
	names := make([]string, 0, 3)
	for _, t := range tools {
		if t.Name != "" {
			names = append(names, t.Name)
		}
	}
	label := strings.Join(names, " · ")
	if len(tools) > len(names) {
		label = strings.TrimSpace(label + " 等 " + itoa(len(tools)) + " 项")
	}
	return firstNonEmpty(label, "工具调用")
}

func codeView(cx *core.Scope, text string) core.Node {
	c := ui.ColorsOf(cx)
	t := core.Text{Content: text, Style: core.Style{FontFamily: ui.Mono, FontSize: 12, LineHeight: 17},
		StyleFunc: func() core.Style { return core.Style{Color: c.Text()} }}
	t.Selectable = core.SelectableOn
	return core.View{Style: core.Style{Background: c.Inset(), BorderWidth: 1, BorderColor: c.Border(), CornerRadius: core.Points(10), Padding: core.All(10)}, Children: []core.Node{
		core.Scroll{Style: core.Style{MaxHeight: core.Pt(280)}, Children: []core.Node{t}},
	}}
}

func messageImages(cx *core.Scope, m app.Message) []core.Node {
	out := make([]core.Node, 0, len(m.Images))
	for _, url := range m.Images {
		url := url
		out = append(out, ui.Image{Source: core.ImageSource{URI: url}, Label: "图片", ResizeMode: core.Contain,
			Style: core.Style{MaxWidth: core.Pt(260), CornerRadius: core.Points(10)}})
	}
	return out
}

// approvalCard asks for one pending approval's answer.
func (a *mobileApp) approvalCard(cx *core.Scope, ap app.Approval) core.Node {
	c := ui.ColorsOf(cx)
	title := firstNonEmpty(ap.Title, "需要你的确认")
	options := ap.Options
	buttons := make([]core.Node, 0, len(options))
	for i, opt := range options {
		opt := opt
		variant := ui.ButtonOutline
		if i == 0 {
			variant = ui.ButtonPrimary
		}
		buttons = append(buttons, ui.Button{Text: firstNonEmpty(opt.Label, opt.Value), Variant: variant, Flex: 1, OnPress: func() {
			a.answerApproval(ap, opt.Value)
		}})
	}
	if len(buttons) == 0 {
		buttons = append(buttons,
			ui.Button{Text: "允许", Variant: ui.ButtonPrimary, Flex: 1, OnPress: func() { a.answerApproval(ap, app.ApprovalAllow) }},
			ui.Button{Text: "拒绝", Variant: ui.ButtonOutline, Flex: 1, OnPress: func() { a.answerApproval(ap, app.ApprovalDeny) }},
		)
	}
	children := []core.Node{
		hrow(ui.Icon(lucide.ShieldOff, 15, c.Warn), ui.Text(title, 13, ui.Semibold, c.Text)),
	}
	if ap.Detail != "" {
		children = append(children, muted(cx, model.Collapse(ap.Detail, 160)))
	}
	children = append(children, core.View{Style: core.Style{Direction: core.Row, Gap: 8}, Children: buttons})
	return core.View{Style: core.Style{Gap: 8, Padding: core.All(12), Background: c.Surface(), BorderWidth: 1, BorderColor: c.Warn(), CornerRadius: core.Points(14)}, Children: children}
}

// panelSheet is the model / thinking / permission / agent chooser.
func (a *mobileApp) panelSheet(cx *core.Scope, panel *core.Signal[string], models *core.Signal[[]app.ModelGroup], modelErr *core.Signal[string],
	agents *core.Signal[[]app.AgentPreset], session func() *app.Session, pickAgent func(string)) core.Node {
	c := ui.ColorsOf(cx)
	selectRow := func(label, detail string, selected bool, onPress func()) core.Node {
		return pressRow(cx, label, []core.Node{
			core.View{Style: core.Style{Width: core.Pt(20)}, Children: []core.Node{
				core.Show{When: func() bool { return selected }, Then: func(cx *core.Scope) core.Node { return ui.Icon(lucide.Check, 16, c.Accent) }},
			}},
			core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{body(cx, label), muted(cx, detail)}},
		}, onPress)
	}

	return ui.Sheet{Open: func() bool { return panel.Get() != "" }, OnClose: func() { panel.Set("") }, Label: "会话设置", Children: []core.Node{
		core.Dynamic(func(cx *core.Scope) core.Node {
			kind := panel.Get()
			s := session()
			header := "会话设置"
			switch kind {
			case "model":
				header = "模型"
			case "thinking":
				header = "思考强度"
			case "permission":
				header = "权限"
			case "agent":
				header = "Agent"
			}
			var rows []core.Node
			switch kind {
			case "model":
				if modelErr.Get() != "" {
					rows = append(rows, muted(cx, modelErr.Get()))
				}
				if len(models.Get()) == 0 {
					rows = append(rows, core.View{Style: core.Style{Padding: core.All(16), AlignItems: core.AlignCenter}, Children: []core.Node{ui.Spinner{Size: 16}}})
				}
				for _, g := range models.Get() {
					rows = append(rows, sectionTitle(cx, g.Provider))
					for _, m := range g.Models {
						m := m
						selected := s != nil && (s.ModelID == m.ID || s.ModelID == m.Provider+"/"+m.ID)
						rows = append(rows, selectRow(m.Name, m.ID, selected, func() {
							a.applyModel(sessionID(s), m)
							panel.Set("")
						}))
					}
				}
			case "thinking":
				for _, ch := range thinkingChoices {
					ch := ch
					selected := s != nil && strings.EqualFold(s.Thinking, ch.id)
					rows = append(rows, selectRow(ch.label, ch.id, selected, func() {
						a.applyThinking(sessionID(s), ch.id)
						panel.Set("")
					}))
				}
			case "permission":
				if s != nil && s.Backend != "dsh" && s.Backend != "acp" {
					rows = append(rows, muted(cx, "这个会话的权限由 Pi 的审批请求控制，没有预设可切换。"))
				}
				for _, ch := range permissionChoices {
					ch := ch
					selected := s != nil && s.Permission == ch.id
					rows = append(rows, selectRow(ch.label, ch.id, selected, func() {
						a.applyPermission(sessionID(s), ch.id)
						panel.Set("")
					}))
				}
			case "agent":
				rows = append(rows, muted(cx, "换 Agent 会以同一个项目新建会话；当前会话保持不动。"))
				for _, p := range agents.Get() {
					p := p
					selected := s != nil && s.AgentID == p.ID
					rows = append(rows, selectRow(p.Name, firstNonEmpty(p.Description, model.BackendLabel(p.Backend)), selected, func() {
						pickAgent(p.ID)
					}))
				}
			}
			return core.View{Style: core.Style{Gap: 10}, Children: []core.Node{
				ui.Text(header, 17, ui.Semibold, c.Text),
				core.Scroll{Style: core.Style{MaxHeight: core.Pt(420)}, Children: []core.Node{core.View{Style: core.Style{Gap: 2}, Children: rows}}},
			}}
		}),
	}}
}

func sessionID(s *app.Session) string {
	if s == nil {
		return ""
	}
	return s.ID
}

// menuSheet holds the conversation's real operations.
func (a *mobileApp) menuSheet(cx *core.Scope, menu *core.Signal[bool], id string, session func() *app.Session, nav *base.Nav[route],
	onRename func(), onDelete func()) core.Node {
	c := ui.ColorsOf(cx)
	row := func(icon func() *core.SVG, label string, tint func() core.Color, onPress func()) core.Node {
		return pressRow(cx, label, []core.Node{ui.Icon(icon, 17, tint), grow(), body(cx, label)}, onPress)
	}
	return ui.Sheet{Open: menu.Get, OnClose: func() { menu.Set(false) }, Label: "会话操作", Children: []core.Node{
		core.Dynamic(func(cx *core.Scope) core.Node {
			s := session()
			if s == nil {
				return core.View{}
			}
			var rows []core.Node
			if s.Running {
				rows = append(rows, row(lucide.Square, "中止当前运行", c.Warn, func() { menu.Set(false); a.abort(id) }))
			}
			rows = append(rows,
				row(lucide.Pencil, "重命名", c.Text, onRename),
				row(lucide.Copy, "复制会话", c.Text, func() { menu.Set(false); a.copySession(id) }),
				row(lucide.Archive, "归档会话", c.Text, func() { menu.Set(false); a.archiveSession(id) }),
				row(lucide.RotateCw, "重启 Agent", c.Text, func() { menu.Set(false); a.restart(id) }),
				row(lucide.Archive, "压缩上下文", c.Text, func() { menu.Set(false); a.compact(id) }),
				row(lucide.Trash, "删除会话", c.Danger, onDelete),
			)
			return core.View{Style: core.Style{Gap: 2}, Children: rows}
		}),
	}}
}

func (a *mobileApp) renameSheet(cx *core.Scope, open *core.Signal[bool], title *core.Signal[string], apply func(string)) core.Node {
	c := ui.ColorsOf(cx)
	return ui.Sheet{Open: open.Get, OnClose: func() { open.Set(false) }, Label: "重命名会话", Children: []core.Node{
		core.Dynamic(func(cx *core.Scope) core.Node {
			return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
				ui.Text("重命名会话", 17, ui.Semibold, c.Text),
				ui.Input{Value: title.Get, OnChange: title.Set, Label: "标题", Placeholder: "会话标题", AutoFocus: true,
					SubmitBehavior: core.SubmitBehaviorBlurAndSubmit, OnSubmit: func(string) {
						open.Set(false)
						apply(strings.TrimSpace(title.Get()))
					}},
				core.View{Style: core.Style{Direction: core.Row, Gap: 8}, Children: []core.Node{
					ui.Button{Text: "取消", Variant: ui.ButtonGhost, OnPress: func() { open.Set(false) }},
					ui.Button{Text: "保存", Variant: ui.ButtonPrimary, Flex: 1, Disabled: func() bool { return strings.TrimSpace(title.Get()) == "" }, OnPress: func() {
						open.Set(false)
						apply(strings.TrimSpace(title.Get()))
					}},
				}},
			}}
		}),
	}}
}

func (a *mobileApp) confirmSheet(cx *core.Scope, open *core.Signal[bool], heading, detail, action string, run func()) core.Node {
	c := ui.ColorsOf(cx)
	return ui.Sheet{Open: open.Get, OnClose: func() { open.Set(false) }, Label: heading, Children: []core.Node{
		core.Dynamic(func(cx *core.Scope) core.Node {
			return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
				ui.Text(heading, 17, ui.Semibold, c.Text),
				body(cx, detail),
				core.View{Style: core.Style{Direction: core.Row, Gap: 8}, Children: []core.Node{
					ui.Button{Text: "取消", Variant: ui.ButtonGhost, OnPress: func() { open.Set(false) }},
					ui.Button{Text: action, Variant: ui.ButtonDanger, Flex: 1, OnPress: func() { open.Set(false); run() }},
				}},
			}}
		}),
	}}
}

// sessionUpdated is the age label used by the header subtitle.
func sessionUpdated(t time.Time) string { return model.RelativeTime(time.Now(), t) }
