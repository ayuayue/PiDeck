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

// Root builds the app: the splash until the secure store answers, then the
// connect screen or the three tabs.
func Root(cx *core.Scope) core.Node {
	ui.SetAdapt(cx, ui.Adapt{Touch: ui.TouchAuto, Compact: ui.CompactAuto, System: ui.SystemAuto})
	a := newApp(cx)
	a.start()
	return core.Stack{Style: core.Style{FlexGrow: 1}, Children: []core.Node{
		core.Show{When: a.loaded.Get, Then: func(cx *core.Scope) core.Node {
			return core.Dynamic(func(cx *core.Scope) core.Node {
				if a.creds.Get() == nil {
					return a.connectScreen(cx)
				}
				return a.shell(cx)
			})
		}, Else: func(cx *core.Scope) core.Node { return splash(cx) }},
		ui.Toasts{Toaster: a.toasts, Placement: ui.ToastTop},
	}}
}

func splash(cx *core.Scope) core.Node {
	c := ui.ColorsOf(cx)
	return core.View{Style: core.Style{FlexGrow: 1, AlignItems: core.AlignCenter, JustifyContent: core.JustifyCenter, Gap: 14},
		Children: []core.Node{
			ui.Icon(lucide.Server, 34, c.Accent),
			ui.Text("PiDeck", 18, ui.Semibold, c.Text),
			ui.Spinner{Size: 18},
		}}
}

// shell is the three tabs. Each keeps a nav stack of its own so a chat can
// be pushed from either the workbench or the session list.
func (a *mobileApp) shell(cx *core.Scope) core.Node {
	tab := core.NewSignal(cx, 0)
	return ui.TabShell{
		Selected: tab.Get,
		OnChange: tab.Set,
		Tabs: []ui.ShellTab{
			{Text: "工作台", Label: "工作台", Icon: lucide.House, Content: a.workTab},
			{Text: "会话", Label: "会话", Icon: lucide.MessagesSquare, Content: a.sessionsTab},
			{Text: "设置", Label: "设置", Icon: lucide.Settings, Content: a.settingsTab},
		},
	}
}

// route names a page of a tab's stack.
type route struct {
	kind routeKind
	id   string
}

type routeKind uint8

const (
	rRoot routeKind = iota
	rProject
	rChat
)

// workTab is the workbench: running tasks to take over, then projects.
func (a *mobileApp) workTab(cx *core.Scope) core.Node {
	nav := base.NewNav[route](cx, route{})
	return nav.Stack(core.Style{FlexGrow: 1, MinHeight: core.Pt(0)}, func(cx *core.Scope, r route, depth func() int) base.NavPage {
		switch r.kind {
		case rProject:
			return a.projectPage(cx, nav, r.id)
		case rChat:
			return a.chatPage(cx, nav, r.id)
		}
		return a.workPage(cx, nav)
	})
}

func (a *mobileApp) sessionsTab(cx *core.Scope) core.Node {
	nav := base.NewNav[route](cx, route{})
	return nav.Stack(core.Style{FlexGrow: 1, MinHeight: core.Pt(0)}, func(cx *core.Scope, r route, depth func() int) base.NavPage {
		if r.kind == rChat {
			return a.chatPage(cx, nav, r.id)
		}
		return a.sessionsPage(cx, nav)
	})
}

func (a *mobileApp) settingsTab(cx *core.Scope) core.Node {
	return a.settingsPage(cx)
}

// page wraps a body in a nav page with a header and safe areas.
func (a *mobileApp) page(cx *core.Scope, title string, back func(), trailing []core.Node, body core.Node) base.NavPage {
	header := ui.NavHeader{Title: title, BackLabel: "返回", Trailing: trailing}
	if back != nil {
		header.OnBack = back
	}
	return ui.NavPage(cx, base.NavPage{Title: title, Children: []core.Node{body}}, header)
}

// --- small shared pieces ---------------------------------------------------

func cardStyle(cx *core.Scope) core.Style {
	c := ui.ColorsOf(cx)
	return core.Style{Background: c.Surface(), BorderWidth: 1, BorderColor: c.Border(), CornerRadius: core.Points(16),
		Padding: core.All(14), Gap: 10, Direction: core.Column}
}

func sectionTitle(cx *core.Scope, s string) core.Text {
	c := ui.ColorsOf(cx)
	return ui.Text(s, 12, ui.Semibold, c.Muted)
}

func strong(cx *core.Scope, s string) core.Text {
	c := ui.ColorsOf(cx)
	t := ui.Text(s, 14, ui.Semibold, c.Text)
	t.MaxLines = 1
	return t
}

func body(cx *core.Scope, s string) core.Text {
	c := ui.ColorsOf(cx)
	return ui.Text(s, 13, ui.Regular, c.Text)
}

func muted(cx *core.Scope, s string) core.Text {
	c := ui.ColorsOf(cx)
	t := ui.Text(s, 12, ui.Regular, c.Muted)
	t.MaxLines = 2
	return t
}

func divider(cx *core.Scope) core.View {
	c := ui.ColorsOf(cx)
	return core.View{Style: core.Style{Height: core.Pt(1), Background: c.Line()}}
}

func grow() core.View { return core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0)}} }

func hrow(children ...core.Node) core.View {
	return core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8}, Children: children}
}

func chevron(cx *core.Scope) core.Node {
	c := ui.ColorsOf(cx)
	return ui.Icon(lucide.ChevronRight, 16, c.Faint)
}

// pressRow is a full-width tappable row with a 48-point touch target.
func pressRow(cx *core.Scope, label string, children []core.Node, onPress func()) core.View {
	return core.View{Role: core.RoleButton, Label: label, OnPress: func(core.PressEvent) { onPress() },
		Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 10, MinHeight: core.Pt(48),
			Padding: core.Symmetric(8, 0), MinWidth: core.Pt(0)}, Children: children}
}

func (a *mobileApp) statusChip(cx *core.Scope) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		h := a.health.Get()
		text, variant := "未连接", ui.BadgeNeutral
		switch h.Phase {
		case model.PhaseOnline:
			text, variant = "在线", ui.BadgeSuccess
		case model.PhaseConnecting:
			text, variant = "连接中", ui.BadgeAccent
		case model.PhaseReconnecting:
			text, variant = "重连中", ui.BadgeWarn
		case model.PhaseUnauthorized:
			text, variant = "已失效", ui.BadgeDanger
		}
		return ui.Badge{Text: text, Variant: variant}
	})
}

func (a *mobileApp) hostName() string {
	if c := a.credentials(); c != nil && c.HostName != "" {
		return c.HostName
	}
	return "PiDeck 宿主"
}

func (a *mobileApp) openChat(nav *base.Nav[route], id string) {
	nav.Push(route{kind: rChat, id: id})
}

// --- connect ---------------------------------------------------------------

func (a *mobileApp) connectScreen(cx *core.Scope) core.Node {
	c := ui.ColorsOf(cx)
	invite := core.NewSignal(cx, "")
	addr := core.NewSignal(cx, "")
	code := core.NewSignal(cx, "")

	pair := func() { a.pair(invite.Get(), addr.Get(), code.Get()) }
	scan := func() {
		a.cx.ScanCode(core.ScanOptions{Kinds: []core.CodeKind{core.CodeQR}}, func(scanned *core.ScannedCode, err error) {
			a.cx.Post(func() {
				switch {
				case err != nil:
					a.toast(ui.ToastWarning, "未能扫码", err.Error())
				case scanned == nil || strings.TrimSpace(scanned.Text) == "":
				default:
					invite.Set(strings.TrimSpace(scanned.Text))
					a.pair(invite.Get(), "", "")
				}
			})
		})
	}

	return core.Scroll{Style: core.Style{FlexGrow: 1, Background: c.Background()}, Children: []core.Node{
		core.View{Style: core.Style{Padding: core.All(20), Gap: 18, PaddingEnv: core.EnvEdges{Bottom: core.EnvSafeArea}},
			Children: []core.Node{
				core.View{Style: core.Style{Gap: 6, Padding: core.Symmetric(10, 0)}, Children: []core.Node{
					ui.Text("连接 PiDeck", 24, ui.Semibold, c.Text),
					ui.Text("在电脑上打开 PiDeck 的“远程访问”，把配对链接或短码连到这里。", 13, ui.Regular, c.Muted),
				}},
				core.View{Style: cardStyle(cx), Children: []core.Node{
					sectionTitle(cx, "配对链接 / 二维码"),
					ui.Input{Value: invite.Get, OnChange: invite.Set, Label: "配对链接",
						Placeholder: "pideck://pair?url=…&code=…", NoAutoCorrect: true, AutoCapitalize: core.AutoCapitalizeNone,
						KeyboardType: core.KeyboardURL, SubmitBehavior: core.SubmitBehaviorBlurAndSubmit, OnSubmit: func(string) { pair() }},
					core.View{Style: core.Style{Direction: core.Row, Gap: 8}, Children: []core.Node{
						ui.Button{Text: "扫码", Icon: lucide.ScanLine, Variant: ui.ButtonOutline, OnPress: scan},
						ui.Button{Text: "用链接连接", Variant: ui.ButtonPrimary, Flex: 1, OnPress: pair,
							Busy: a.pairing.Get, Disabled: func() bool { return a.pairing.Get() }},
					}},
				}},
				core.View{Style: cardStyle(cx), Children: []core.Node{
					sectionTitle(cx, "地址 + 8 位短码"),
					ui.Input{Value: addr.Get, OnChange: addr.Set, Label: "宿主地址",
						Placeholder: "https://pi.tail1234.ts.net/", NoAutoCorrect: true, AutoCapitalize: core.AutoCapitalizeNone,
						KeyboardType: core.KeyboardURL},
					ui.Input{Value: code.Get, OnChange: func(v string) {
						if normalized, err := model.NormalizeCode(v); err == nil {
							code.Set(normalized)
						} else {
							code.Set(v)
						}
					}, Label: "短码",
						Placeholder: "8 位数字", KeyboardType: core.KeyboardNumber, MaxLength: 8,
						SubmitBehavior: core.SubmitBehaviorBlurAndSubmit, OnSubmit: func(string) { pair() }},
					ui.Button{Text: "用短码连接", Variant: ui.ButtonPrimary, OnPress: pair, Flex: 1,
						Busy: a.pairing.Get, Disabled: func() bool { return a.pairing.Get() }},
				}},
				core.View{Style: cardStyle(cx), Children: []core.Node{
					sectionTitle(cx, "用 Tailscale 打开局域网入口"),
					ui.Text("1. 电脑与手机都登录同一个 Tailscale 网络。\n2. 在电脑终端运行：tailscale serve --bg 3000\n3. PiDeck 设置的远程访问页会给出带地址和短码的二维码，扫码即可。", 13, ui.Regular, c.Text),
					ui.Text("只通过 Tailscale 内网访问，不要把 PiDeck 的端口暴露到公网。", 12, ui.Regular, c.Warn),
				}},
				core.View{Style: core.Style{Gap: 4, Padding: core.Symmetric(0, 6)}, Children: []core.Node{
					ui.Text("凭据保存在系统 Keychain / Android Keystore，不会上传。", 12, ui.Regular, c.Faint),
					ui.Text("版本 "+core.App().Version, 12, ui.Regular, c.Faint),
				}},
			}},
	}}
}

// shortID keeps long ids readable in labels.
func shortID(id string) string {
	if len(id) <= 8 {
		return id
	}
	return id[:8]
}

// sessionRow is a session in a list: title, project and status.
func (a *mobileApp) sessionRow(cx *core.Scope, nav *base.Nav[route], s app.Session, projectName string) core.Node {
	running := s.Running
	line := projectName
	if sub := model.SessionSubtitle(s); sub != "" {
		if line == "" {
			line = sub
		} else {
			line = line + " · " + sub
		}
	}
	if rel := model.RelativeTime(time.Now(), s.UpdatedAt); rel != "" {
		line = strings.TrimSpace(line + " · " + rel)
	}
	if running {
		if badge := model.RunBadge(s.RunStatus); badge != "" {
			line = badge + " · " + line
		}
	}
	title := s.Title
	if strings.TrimSpace(title) == "" {
		title = "未命名会话"
	}
	leading := ui.Icon(lucide.MessageCircle, 17, func() core.Color { return ui.ColorsOf(cx).Muted() })
	if running {
		leading = ui.Icon(lucide.Activity, 17, func() core.Color { return ui.ColorsOf(cx).Accent() })
	}
	return pressRow(cx, title, []core.Node{
		leading,
		core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0), Gap: 2}, Children: []core.Node{
			strong(cx, title),
			muted(cx, line),
		}},
		core.Show{When: func() bool { return running }, Then: func(cx *core.Scope) core.Node {
			return ui.Badge{Text: "运行中", Variant: ui.BadgeAccent}
		}},
		chevron(cx),
	}, func() { a.openChat(nav, s.ID) })
}
