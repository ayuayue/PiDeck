package main

import (
	"strings"
	"time"

	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"

	"pideck/mobile/internal/app"
	"pideck/mobile/internal/model"
)

// searchField is the compact search input shared by the lists.
func searchField(cx *core.Scope, value *core.Signal[string], placeholder string) core.Node {
	c := ui.ColorsOf(cx)
	return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8,
		Background: c.Field(), CornerRadius: core.Points(12), Padding: core.Symmetric(6, 10), BorderWidth: 1, BorderColor: c.FieldBorder()},
		Children: []core.Node{
			ui.Icon(lucide.Search, 16, c.Muted),
			ui.Input{Value: value.Get, OnChange: value.Set, Placeholder: placeholder, Label: placeholder,
				Style: core.Style{FlexGrow: 1, BorderWidth: 0, Background: core.Transparent}, AutoCapitalize: core.AutoCapitalizeNone, NoAutoCorrect: true},
		}}
}

func emptyState(cx *core.Scope, title, detail string, action core.Node) core.Node {
	c := ui.ColorsOf(cx)
	children := []core.Node{
		ui.Icon(lucide.Server, 26, c.Faint),
		ui.Text(title, 14, ui.Semibold, c.Text),
		ui.Text(detail, 12, ui.Regular, c.Muted),
	}
	if action != nil {
		children = append(children, action)
	}
	return core.View{Style: core.Style{Gap: 8, Padding: core.All(18), AlignItems: core.AlignCenter, Background: c.Surface(),
		BorderWidth: 1, BorderColor: c.Border(), CornerRadius: core.Points(16)}, Children: children}
}

// healthBanner explains a broken connection above the lists.
func (a *mobileApp) healthBanner(cx *core.Scope) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		h := a.health.Get()
		if h.Phase == model.PhaseOnline {
			return core.View{}
		}
		c := ui.ColorsOf(cx)
		tone := c.Warn
		auth := h.Phase == model.PhaseUnauthorized
		title, detail := "连接中断", "正在重试；下拉或点“重试”可立即再连。"
		if auth {
			tone = c.Danger
			if !a.revoked.Get() {
				title = "配对已失效"
				detail = "桌面撤销了这台设备，请重新扫码配对。"
			} else {
				title = "已撤销"
				detail = "本机凭据已清除，回到连接页重新配对。"
			}
		} else if h.LastErr != "" {
			detail = h.LastErr
		}
		var action core.Node
		if !auth {
			action = ui.Button{Text: "重试", Variant: ui.ButtonOutline, Size: ui.SizeSmall, OnPress: func() { a.kick() }}
		}
		return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 10, Padding: core.All(12),
			Background: c.Surface(), BorderWidth: 1, BorderColor: tone(), CornerRadius: core.Points(14)},
			Children: []core.Node{ui.Icon(lucide.WifiOff, 16, tone), core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
				ui.Text(title, 13, ui.Semibold, tone), ui.Text(detail, 12, ui.Regular, c.Muted)}}, action}}
	})
}

// --- workbench -------------------------------------------------------------

func (a *mobileApp) workPage(cx *core.Scope, nav *base.Nav[route]) base.NavPage {
	query := core.NewSignal(cx, "")
	showSearch := core.NewSignal(cx, false)
	open := core.NewSignal(cx, false)
	project := core.NewSignal(cx, "")
	agent := core.NewSignal(cx, "")
	title := core.NewSignal(cx, "")
	agents := core.NewSignalFunc(cx, []app.AgentPreset(nil), nil)
	load := func() {
		a.fetchAgents(func(list []app.AgentPreset, err error) {
			if err == nil {
				agents.Set(list)
			}
		})
	}
	newSession := func() {
		load()
		project.Set("")
		agent.Set("")
		title.Set("")
		open.Set(true)
	}

	body := core.Scroll{Style: core.Style{FlexGrow: 1}, Children: []core.Node{
		core.View{Style: core.Style{Padding: core.All(16), Gap: 14, PaddingEnv: core.EnvEdges{Bottom: core.EnvSafeArea}}, Children: []core.Node{
			core.Show{When: showSearch.Get, Then: func(cx *core.Scope) core.Node {
				return searchField(cx, query, "搜索项目或会话")
			}},
			a.healthBanner(cx),
			core.Dynamic(func(cx *core.Scope) core.Node { return a.workBody(cx, nav, query.Get()) }),
		}},
	}}

	view := core.Stack{Style: core.Style{FlexGrow: 1}, Children: []core.Node{
		body,
		a.createSheet(cx, open, title, project, agent, agents),
	}}
	return a.page(cx, "工作台", nil, []core.Node{
		a.statusChip(cx),
		ui.IconButton{Icon: lucide.Search, Label: "搜索", OnPress: func() { showSearch.Set(!showSearch.Get()) }},
		ui.IconButton{Icon: lucide.Plus, Label: "新建会话", OnPress: newSession},
	}, view)
}

func (a *mobileApp) workBody(cx *core.Scope, nav *base.Nav[route], query string) core.Node {
	st := a.state.Get()
	if len(st.Projects) == 0 && len(st.Sessions) == 0 {
		return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
			emptyState(cx, "还没有项目", "在电脑上的 PiDeck 打开一个项目后，这里会出现。", nil),
			ui.Button{Text: "刷新", Icon: lucide.RefreshCw, Variant: ui.ButtonOutline, OnPress: func() { a.kick() }},
		}}
	}

	var out []core.Node
	if running := model.Running(st.Sessions); len(running) > 0 && query == "" {
		out = append(out, sectionTitle(cx, "运行中"))
		for _, s := range running {
			out = append(out, a.runningCard(cx, nav, s, st))
		}
	}

	groups := model.GroupByProject(st.Projects, st.Sessions)
	found := 0
	for _, g := range groups {
		sessions := model.FilterSessions(g.Sessions, query)
		if query != "" && len(sessions) == 0 {
			continue
		}
		found++
		out = append(out, a.projectCard(cx, nav, g, sessions))
	}
	if query != "" && found == 0 {
		out = append(out, emptyState(cx, "没有匹配", "换个关键词，或清空搜索。", nil))
	}
	return core.View{Style: core.Style{Gap: 14}, Children: out}
}

func (a *mobileApp) runningCard(cx *core.Scope, nav *base.Nav[route], s app.Session, st app.State) core.Node {
	c := ui.ColorsOf(cx)
	approvals := 0
	for _, ap := range st.Approvals {
		if ap.SessionID == s.ID {
			approvals++
		}
	}
	children := []core.Node{
		hrow(
			ui.Icon(lucide.Activity, 16, c.Accent),
			core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
				strong(cx, model.TitleOr(s.Title)),
				muted(cx, model.ProjectName(a.projectPath(s.ProjectID))+" · "+model.RunBadge(s.RunStatus)),
			}},
			grow(),
			core.Show{When: func() bool { return approvals > 0 }, Then: func(cx *core.Scope) core.Node {
				return ui.Badge{Text: "待审批", Variant: ui.BadgeWarn}
			}},
		),
		core.View{Style: core.Style{Direction: core.Row, Gap: 8}, Children: []core.Node{
			ui.Button{Text: "接手", Icon: lucide.ArrowUpRight, Variant: ui.ButtonPrimary, Flex: 1, OnPress: func() { a.openChat(nav, s.ID) }},
			ui.Button{Text: "中止", Variant: ui.ButtonOutline, OnPress: func() { a.abort(s.ID) }},
		}},
	}
	card := core.View{Style: cardStyle(cx), Children: children}
	return card
}

func (a *mobileApp) projectCard(cx *core.Scope, nav *base.Nav[route], g model.Grouped, sessions []app.Session) core.Node {
	c := ui.ColorsOf(cx)
	rows := []core.Node{
		pressRow(cx, "打开项目 "+g.Project.Name, []core.Node{
			ui.Icon(lucide.FolderGit2, 17, c.Accent),
			core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
				strong(cx, g.Project.Name),
				muted(cx, g.Project.Path),
			}},
			ui.Badge{Text: itoa(len(g.Sessions)), Variant: ui.BadgeNeutral},
			chevron(cx),
		}, func() { nav.Push(route{kind: rProject, id: g.Project.ID}) }),
	}
	if len(sessions) > 0 {
		rows = append(rows, divider(cx))
		for _, s := range sessions {
			rows = append(rows, a.sessionRow(cx, nav, s, ""))
		}
	} else {
		rows = append(rows, muted(cx, "这个项目还没有会话"))
	}
	return core.View{Style: cardStyle(cx), Children: rows}
}

func (a *mobileApp) projectPage(cx *core.Scope, nav *base.Nav[route], projectID string) base.NavPage {
	query := core.NewSignal(cx, "")
	name := model.ProjectName(a.projectPath(projectID))
	body := core.Scroll{Style: core.Style{FlexGrow: 1}, Children: []core.Node{
		core.View{Style: core.Style{Padding: core.All(16), Gap: 12, PaddingEnv: core.EnvEdges{Bottom: core.EnvSafeArea}}, Children: []core.Node{
			searchField(cx, query, "搜索这个项目的会话"),
			core.Dynamic(func(cx *core.Scope) core.Node {
				st := a.state.Get()
				list := make([]app.Session, 0, 8)
				for _, s := range st.Sessions {
					if s.ProjectID == projectID {
						list = append(list, s)
					}
				}
				list = model.FilterSessions(list, query.Get())
				if len(list) == 0 {
					return emptyState(cx, "没有会话", "在这个项目里新建一个会话开始工作。", nil)
				}
				return core.View{Style: cardStyle(cx), Children: []core.Node{
					core.Each(func() []app.Session { return list }, func(s app.Session) string { return s.ID },
						func(cx *core.Scope, item func() app.Session, index func() int) core.Node {
							return a.sessionRow(cx, nav, item(), "")
						}),
				}}
			}),
		}},
	}}
	return a.page(cx, name, func() { nav.Pop(1) }, []core.Node{
		ui.IconButton{Icon: lucide.Plus, Label: "在本项目新建会话", OnPress: func() {
			a.createSession(projectID, "", "", func(id string, err error) {
				if err != nil {
					a.fail(err)
					return
				}
				a.openChat(nav, id)
			})
		}},
	}, body)
}

// --- sessions --------------------------------------------------------------

func (a *mobileApp) sessionsPage(cx *core.Scope, nav *base.Nav[route]) base.NavPage {
	query := core.NewSignal(cx, "")
	archivedOpen := core.NewSignal(cx, false)
	archived := core.NewSignalFunc(cx, []app.ArchivedSession(nil), nil)
	archivedLoaded := core.NewSignal(cx, false)
	archivedErr := core.NewSignal(cx, "")
	loadArchived := func() {
		archivedErr.Set("")
		a.fetchArchived(func(list []app.ArchivedSession, err error) {
			if err != nil {
				archivedErr.Set(err.Error())
				return
			}
			archived.Set(list)
			archivedLoaded.Set(true)
		})
	}
	scroll := core.Scroll{Style: core.Style{FlexGrow: 1}, Children: []core.Node{
		core.View{Style: core.Style{Padding: core.All(16), Gap: 12, PaddingEnv: core.EnvEdges{Bottom: core.EnvSafeArea}}, Children: []core.Node{
			searchField(cx, query, "搜索全部会话"),
			core.Dynamic(func(cx *core.Scope) core.Node {
				st := a.state.Get()
				list := model.FilterSessions(st.Sessions, query.Get())
				if len(list) == 0 {
					if query.Get() != "" {
						return emptyState(cx, "没有匹配", "换个关键词试试。", nil)
					}
					return emptyState(cx, "还没有会话", "在电脑上的 PiDeck 里创建一个会话，或在工作台新建。", nil)
				}
				return core.View{Style: cardStyle(cx), Children: []core.Node{
					core.Each(func() []app.Session { return list }, func(s app.Session) string { return s.ID },
						func(cx *core.Scope, item func() app.Session, index func() int) core.Node {
							s := item()
							return a.sessionRow(cx, nav, s, model.ProjectName(a.projectPath(s.ProjectID)))
						}),
				}}
			}),
		}},
	}}
	sheet := ui.Sheet{Open: func() bool { return archivedOpen.Get() }, OnClose: func() { archivedOpen.Set(false) }, Label: "已归档会话", Children: []core.Node{
		core.Dynamic(func(cx *core.Scope) core.Node {
			c := ui.ColorsOf(cx)
			out := []core.Node{
				ui.Text("已归档", 17, ui.Semibold, c.Text),
				body(cx, "归档的会话不占工作台，恢复后会回到原来的项目。"),
			}
			if !archivedLoaded.Get() {
				out = append(out, ui.Text("正在读取…", 13, ui.Regular, c.Muted))
			}
			if msg := archivedErr.Get(); msg != "" {
				out = append(out, body(cx, msg), ui.Button{Text: "重试", Variant: ui.ButtonOutline, OnPress: loadArchived})
			}
			if archivedLoaded.Get() && len(archived.Get()) == 0 {
				out = append(out, ui.Text("没有已归档的会话", 13, ui.Regular, c.Muted))
			}
			for _, item := range archived.Get() {
				item := item
				meta := firstNonEmpty(item.Backend, "会话")
				out = append(out, core.View{Style: core.Style{Gap: 8}, Children: []core.Node{
					ui.Text(firstNonEmpty(item.Title, "未命名会话"), 14, ui.Semibold, c.Text),
					ui.Text(meta, 11, ui.Regular, c.Muted),
					ui.Button{Text: "恢复", Variant: ui.ButtonOutline, OnPress: func() {
						a.restoreArchived(item.ArchiveID, func(err error) {
							if err == nil {
								loadArchived()
							}
						})
					}},
				}})
			}
			return core.View{Style: core.Style{Gap: 12}, Children: out}
		}),
	}}
	return a.page(cx, "会话", nil, []core.Node{
		ui.IconButton{Icon: lucide.Archive, Label: "已归档", OnPress: func() {
			archivedLoaded.Set(false)
			archivedOpen.Set(true)
			loadArchived()
		}},
	}, core.Stack{Style: core.Style{FlexGrow: 1}, Children: []core.Node{scroll, sheet}})
}

// --- settings --------------------------------------------------------------

func (a *mobileApp) settingsPage(cx *core.Scope) core.Node {
	confirm := core.NewSignal(cx, "")
	agents := a.newAgentManager(cx)
	c := ui.ColorsOf(cx)
	creds := a.creds.Get()

	infoRow := func(label, value string) core.Node {
		return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 10, MinHeight: core.Pt(44)}, Children: []core.Node{
			ui.Text(label, 13, ui.Regular, c.Muted),
			grow(),
			ui.Text(value, 13, ui.Medium, c.Text),
		}}
	}

	connChildren := []core.Node{sectionTitle(cx, "连接")}
	if creds != nil {
		connChildren = append(connChildren,
			infoRow("宿主", firstNonEmpty(creds.HostName, creds.BaseURL)),
			infoRow("地址", creds.BaseURL),
			infoRow("设备", shortID(creds.DeviceID)),
			core.Dynamic(func(cx *core.Scope) core.Node {
				h := a.health.Get()
				v := ui.Badge{Text: "在线", Variant: ui.BadgeSuccess}
				switch h.Phase {
				case model.PhaseConnecting:
					v = ui.Badge{Text: "连接中", Variant: ui.BadgeAccent}
				case model.PhaseReconnecting:
					v = ui.Badge{Text: "重连中", Variant: ui.BadgeWarn}
				case model.PhaseUnauthorized:
					v = ui.Badge{Text: "已失效", Variant: ui.BadgeDanger}
				}
				return hrow(ui.Text("状态", 13, ui.Regular, c.Muted), grow(), v)
			}),
		)
	}

	actions := []core.Node{
		pressRow(cx, "重新连接", []core.Node{ui.Icon(lucide.RefreshCw, 17, c.Accent), grow(), body(cx, "重新连接"), chevron(cx)},
			func() { a.kick() }),
		divider(cx),
		pressRow(cx, "Agent 管理", []core.Node{ui.Icon(lucide.Bot, 17, c.Accent), grow(), body(cx, "新建、编辑或删除 Agent"), chevron(cx)},
			func() { agents.show() }),
		divider(cx),
		pressRow(cx, "重新配对", []core.Node{ui.Icon(lucide.QrCode, 17, c.Text), grow(), body(cx, "换一台电脑或重新扫码"), chevron(cx)},
			func() { confirm.Set("repair") }),
		divider(cx),
		pressRow(cx, "撤销这台设备", []core.Node{ui.Icon(lucide.ShieldOff, 17, c.Warn), grow(), body(cx, "在电脑上删除本机凭据"), chevron(cx)},
			func() { confirm.Set("revoke") }),
		divider(cx),
		pressRow(cx, "解绑本机", []core.Node{ui.Icon(lucide.LogOut, 17, c.Danger), grow(), body(cx, "清除本机保存的凭据"), chevron(cx)},
			func() { confirm.Set("unbind") }),
	}

	content := core.Scroll{Style: core.Style{FlexGrow: 1}, Children: []core.Node{
		core.View{Style: core.Style{Padding: core.All(16), Gap: 14, PaddingEnv: core.EnvEdges{Bottom: core.EnvSafeArea}}, Children: []core.Node{
			core.View{Style: cardStyle(cx), Children: append(connChildren, divider(cx))},
			core.View{Style: cardStyle(cx), Children: actions},
			core.View{Style: cardStyle(cx), Children: []core.Node{
				sectionTitle(cx, "关于"),
				infoRow("版本", core.App().Version),
				infoRow("构建", core.App().Build),
				ui.Text("PiDeck 手机端通过桌面 PiDeck 的远程访问工作。凭据保存在系统 Keychain / Android Keystore。", 12, ui.Regular, c.Muted),
			}},
		}},
	}}

	sheet := ui.Sheet{Open: func() bool { return confirm.Get() != "" }, OnClose: func() { confirm.Set("") }, Label: "确认操作", Children: []core.Node{
		core.Dynamic(func(cx *core.Scope) core.Node {
			switch confirm.Get() {
			case "repair":
				return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
					ui.Text("重新配对", 17, ui.Semibold, c.Text),
					body(cx, "会清除本机凭据并回到连接页，需要重新扫码或输入短码。"),
					ui.Button{Text: "清除并返回连接页", Variant: ui.ButtonPrimary, OnPress: func() { confirm.Set(""); a.unbind() }},
				}}
			case "revoke":
				return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
					ui.Text("撤销这台设备", 17, ui.Semibold, c.Text),
					body(cx, "桌面会删除本机凭据，之后这台设备无法再连接，直到重新配对。"),
					ui.Button{Text: "撤销这台设备", Variant: ui.ButtonDanger, OnPress: func() { confirm.Set(""); a.revokeDevice() }},
					ui.Button{Text: "取消", Variant: ui.ButtonGhost, OnPress: func() { confirm.Set("") }},
				}}
			case "unbind":
				return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
					ui.Text("解绑本机", 17, ui.Semibold, c.Text),
					body(cx, "只清除这台手机上保存的凭据，桌面的其它设备不受影响。"),
					ui.Button{Text: "解绑", Variant: ui.ButtonDanger, OnPress: func() { confirm.Set(""); a.unbind() }},
					ui.Button{Text: "取消", Variant: ui.ButtonGhost, OnPress: func() { confirm.Set("") }},
				}}
			}
			return core.View{}
		}),
	}}

	return core.Stack{Style: core.Style{FlexGrow: 1}, Children: []core.Node{
		a.page(cx, "设置", nil, nil, content),
		sheet,
		agents.node,
	}}
}

// createSheet is the new-session form: project, agent, title.
func (a *mobileApp) createSheet(cx *core.Scope, open *core.Signal[bool], title, project, agent *core.Signal[string], agents *core.Signal[[]app.AgentPreset]) core.Node {
	c := ui.ColorsOf(cx)
	chooser := func(names []struct{ id, label, detail string }, current *core.Signal[string], pick func(string)) core.Node {
		rows := make([]core.Node, 0, len(names))
		for _, n := range names {
			n := n
			rows = append(rows, pressRow(cx, n.label, []core.Node{
				ui.Icon(lucide.Check, 16, func() core.Color {
					if current.Get() == n.id {
						return c.Accent()
					}
					return core.Transparent
				}),
				core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
					body(cx, n.label), muted(cx, n.detail),
				}},
			}, func() { pick(n.id) }))
		}
		return core.View{Style: core.Style{Gap: 2}, Children: rows}
	}

	return ui.Sheet{Open: open.Get, OnClose: func() { open.Set(false) }, Label: "新建会话", Children: []core.Node{
		core.Dynamic(func(cx *core.Scope) core.Node {
			st := a.state.Get()
			projects := make([]struct{ id, label, detail string }, 0, len(st.Projects))
			for _, p := range st.Projects {
				projects = append(projects, struct{ id, label, detail string }{p.ID, p.Name, p.Path})
			}
			if len(projects) == 0 {
				return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
					ui.Text("新建会话", 17, ui.Semibold, c.Text),
					body(cx, "桌面上还没有项目。先在电脑上的 PiDeck 里打开一个项目。"),
				}}
			}
			presets := make([]struct{ id, label, detail string }, 0, len(agents.Get())+1)
			presets = append(presets, struct{ id, label, detail string }{"", "平台默认", "使用项目当前的默认 Agent"})
			for _, p := range agents.Get() {
				presets = append(presets, struct{ id, label, detail string }{p.ID, p.Name, firstNonEmpty(p.Description, model.BackendLabel(p.Backend))})
			}
			return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
				ui.Text("新建会话", 17, ui.Semibold, c.Text),
				ui.Input{Value: title.Get, OnChange: title.Set, Label: "标题", Placeholder: "可留空，稍后自动生成"},
				sectionTitle(cx, "项目"),
				core.Scroll{Style: core.Style{MaxHeight: core.Pt(200)}, Children: []core.Node{
					chooser(projects, project, func(id string) { project.Set(id) }),
				}},
				sectionTitle(cx, "Agent"),
				core.Scroll{Style: core.Style{MaxHeight: core.Pt(220)}, Children: []core.Node{
					chooser(presets, agent, func(id string) { agent.Set(id) }),
				}},
				core.View{Style: core.Style{Direction: core.Row, Gap: 8}, Children: []core.Node{
					ui.Button{Text: "取消", Variant: ui.ButtonGhost, OnPress: func() { open.Set(false) }},
					ui.Button{Text: "创建", Variant: ui.ButtonPrimary, Flex: 1, Disabled: func() bool { return project.Get() == "" }, OnPress: func() {
						projectID := project.Get()
						if projectID == "" {
							return
						}
						open.Set(false)
						a.createSession(projectID, strings.TrimSpace(title.Get()), agent.Get(), func(id string, err error) {
							if err != nil {
								a.fail(err)
								return
							}
							a.toast(ui.ToastSuccess, "会话已创建", model.TitleOr(title.Get()))
						})
					}},
				}},
			}}
		}),
	}}
}

// --- helpers ---------------------------------------------------------------

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [8]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

// sessionAge is the coarse age shown in a chat header.
func sessionAge(t time.Time) string {
	return model.RelativeTime(time.Now(), t)
}
