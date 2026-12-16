package main

import (
	"strings"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
	"pideck/mobile/internal/app"
)

// agentManager is the Agent preset sheet: list, create, edit and delete on the
// same routes the desktop renderer uses. The settings page creates it once and
// calls show() each time it opens.
type agentManager struct {
	open    *core.Signal[bool]
	list    *core.Signal[[]app.AgentPreset]
	loaded  *core.Signal[bool]
	loadErr *core.Signal[string]
	editID  *core.Signal[string]
	name    *core.Signal[string]
	desc    *core.Signal[string]
	prompt  *core.Signal[string]
	backend *core.Signal[string]
	confirm *core.Signal[bool]
	node    core.Node
	app     *mobileApp
	reload  func()
	show    func()
}

func (a *mobileApp) newAgentManager(cx *core.Scope) *agentManager {
	m := &agentManager{
		open:    core.NewSignal(cx, false),
		list:    core.NewSignalFunc(cx, []app.AgentPreset(nil), nil),
		loaded:  core.NewSignal(cx, false),
		loadErr: core.NewSignal(cx, ""),
		editID:  core.NewSignal(cx, ""),
		name:    core.NewSignal(cx, ""),
		desc:    core.NewSignal(cx, ""),
		prompt:  core.NewSignal(cx, ""),
		backend: core.NewSignal(cx, ""),
		confirm: core.NewSignal(cx, false),
	}
	m.app = a
	m.reload = func() {
		m.loadErr.Set("")
		a.fetchAgents(func(list []app.AgentPreset, err error) {
			if err != nil {
				m.loadErr.Set(err.Error())
				return
			}
			m.list.Set(list)
			m.loaded.Set(true)
		})
	}
	m.show = func() {
		m.open.Set(true)
		m.resetEditor()
		m.reload()
	}
	m.node = ui.Sheet{Open: func() bool { return m.open.Get() }, OnClose: func() { m.open.Set(false) }, Label: "Agent 管理", Children: []core.Node{
		core.Dynamic(func(cx *core.Scope) core.Node {
			if m.editID.Get() == "" {
				return m.listView(cx)
			}
			return m.editView(cx)
		}),
	}}
	return m
}

func (m *agentManager) resetEditor() {
	m.editID.Set("")
	m.name.Set("")
	m.desc.Set("")
	m.prompt.Set("")
	m.backend.Set("")
	m.loadErr.Set("")
	m.confirm.Set(false)
}

func (m *agentManager) edit(agent app.AgentPreset) {
	m.editID.Set(agent.ID)
	m.name.Set(agent.Name)
	m.desc.Set(agent.Description)
	m.prompt.Set(agent.SystemPrompt)
	m.backend.Set(agent.Backend)
	m.loadErr.Set("")
	m.confirm.Set(false)
}

func (m *agentManager) listView(cx *core.Scope) core.Node {
	c := ui.ColorsOf(cx)
	out := []core.Node{
		ui.Text("Agent 管理", 17, ui.Semibold, c.Text),
		body(cx, "与桌面端共用同一份 Agent 预设；新建后即可在工作台选择。"),
		ui.Button{Text: "新建 Agent", Icon: lucide.Plus, Variant: ui.ButtonPrimary, OnPress: func() {
			m.resetEditor()
			m.editID.Set("new")
		}},
	}
	if !m.loaded.Get() {
		out = append(out, ui.Text("正在读取…", 13, ui.Regular, c.Muted))
	}
	if msg := m.loadErr.Get(); msg != "" {
		out = append(out, body(cx, msg), ui.Button{Text: "重试", Variant: ui.ButtonOutline, OnPress: m.reload})
	}
	for _, agent := range m.list.Get() {
		agent := agent
		meta := agent.Backend
		if meta == "" {
			meta = "跟随默认"
		}
		if agent.Builtin {
			meta += " · 内置"
		}
		out = append(out, pressRow(cx, "编辑 "+agent.Name, []core.Node{
			ui.Icon(lucide.Bot, 17, c.Accent),
			core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
				ui.Text(agent.Name, 13, ui.Semibold, c.Text),
				ui.Text(meta, 11, ui.Regular, c.Muted),
			}},
			chevron(cx),
		}, func() { m.edit(agent) }))
	}
	return core.View{Style: core.Style{Gap: 12}, Children: out}
}

func (m *agentManager) editView(cx *core.Scope) core.Node {
	c := ui.ColorsOf(cx)
	creating := m.editID.Get() == "new"
	title := "编辑 Agent"
	if creating {
		title = "新建 Agent"
	}
	header := []core.Node{
		core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: []core.Node{
			ui.IconButton{Icon: lucide.ChevronLeft, Label: "返回列表", OnPress: func() { m.resetEditor() }},
			ui.Text(title, 17, ui.Semibold, c.Text),
		}},
	}
	if m.confirm.Get() {
		return core.View{Style: core.Style{Gap: 12}, Children: append(header,
			body(cx, "删除「"+m.name.Get()+"」后不可恢复，已绑定它的会话会回到默认 Agent。"),
			ui.Button{Text: "删除 Agent", Variant: ui.ButtonDanger, OnPress: func() {
				m.app.deleteAgent(m.editID.Get(), func(err error) {
					if err != nil {
						return
					}
					m.resetEditor()
					m.reload()
				})
			}},
			ui.Button{Text: "取消", Variant: ui.ButtonGhost, OnPress: func() { m.confirm.Set(false) }},
		)}
	}
	fields := []core.Node{
		core.View{Style: core.Style{Gap: 6}, Children: []core.Node{
			ui.Text("名称", 12, ui.Semibold, c.Muted),
			ui.Input{Value: m.name.Get, OnChange: m.name.Set, Placeholder: "例如 代码审查", AutoCapitalize: core.AutoCapitalizeNone, NoAutoCorrect: true},
		}},
		core.View{Style: core.Style{Gap: 6}, Children: []core.Node{
			ui.Text("简介", 12, ui.Semibold, c.Muted),
			ui.Input{Value: m.desc.Get, OnChange: m.desc.Set, Placeholder: "一句话说明它的用处"},
		}},
		core.View{Style: core.Style{Gap: 6}, Children: []core.Node{
			ui.Text("角色设定", 12, ui.Semibold, c.Muted),
			ui.Input{Value: m.prompt.Get, OnChange: m.prompt.Set, Multiline: true, Placeholder: "告诉它该怎么工作"},
		}},
		core.View{Style: core.Style{Gap: 6}, Children: []core.Node{
			ui.Text("后端", 12, ui.Semibold, c.Muted),
			core.View{Style: core.Style{Direction: core.Row, Gap: 8}, Children: []core.Node{
				ui.Button{Text: "默认", Variant: buttonVariant(m.backend.Get() == ""), OnPress: func() { m.backend.Set("") }},
				ui.Button{Text: "pi", Variant: buttonVariant(m.backend.Get() == "pi"), OnPress: func() { m.backend.Set("pi") }},
				ui.Button{Text: "dsh", Variant: buttonVariant(m.backend.Get() == "dsh"), OnPress: func() { m.backend.Set("dsh") }},
			}},
		}},
	}
	if !creating {
		fields = append(fields, ui.Button{Text: "删除 Agent", Variant: ui.ButtonGhost, OnPress: func() { m.confirm.Set(true) }})
	}
	fields = append(fields,
		ui.Button{Text: "保存", Variant: ui.ButtonPrimary, OnPress: func() {
			name := strings.TrimSpace(m.name.Get())
			prompt := strings.TrimSpace(m.prompt.Get())
			if name == "" || prompt == "" {
				m.loadErr.Set("名称和角色设定不能为空")
				return
			}
			m.loadErr.Set("")
			patch := app.AgentPatch{
				Name: name, Description: strings.TrimSpace(m.desc.Get()),
				SystemPrompt: prompt, Backend: m.backend.Get(),
			}
			id := ""
			if !creating {
				id = m.editID.Get()
			}
			a := m.app
			a.saveAgent(id, patch, func(_ app.AgentPreset, err error) {
				if err != nil {
					return
				}
				m.resetEditor()
				m.reload()
			})
		}},
		ui.Button{Text: "取消", Variant: ui.ButtonGhost, OnPress: func() { m.resetEditor() }},
	)
	if msg := m.loadErr.Get(); msg != "" {
		fields = append(fields, ui.Text(msg, 12, ui.Regular, c.Danger))
	}
	return core.View{Style: core.Style{Gap: 12}, Children: append(header, fields...)}
}

func buttonVariant(selected bool) ui.ButtonVariant {
	if selected {
		return ui.ButtonPrimary
	}
	return ui.ButtonOutline
}
