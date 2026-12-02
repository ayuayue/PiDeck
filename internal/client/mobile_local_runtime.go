package client

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"runtime"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// Set only by the local APK builder, which packages the native service and the
// verified Linux bundle together. Ordinary remote clients expose no dead entry.
var androidLocalRuntime string

const localRuntimeComponent = "pideck-local-runtime"

type localRuntimeStatus struct {
	Available  bool   `json:"available"`
	Installed  bool   `json:"installed"`
	Busy       bool   `json:"busy"`
	Ready      bool   `json:"ready"`
	Status     string `json:"status"`
	Error      string `json:"error"`
	Diagnostic string `json:"diagnostic"`
	Connection string `json:"connection"`
	RequestID  int    `json:"requestId"`
}

type mobileLocalRuntime struct {
	mode        *core.Signal[bool]
	state       *core.Signal[localRuntimeStatus]
	request     *core.Signal[string]
	sequence    int
	connectNext bool
	startNext   bool
	remote      mobileRecent
	project     string
}

func newMobileLocalRuntime(cx *core.Scope) mobileLocalRuntime {
	return mobileLocalRuntime{mode: core.NewSignal(cx, false), state: core.NewSignal(cx, localRuntimeStatus{}), request: core.NewSignal(cx, "")}
}

func localRuntimeEnabled() bool { return runtime.GOOS == "android" && androidLocalRuntime == "1" }

func (a *mobileApp) usingLocalHost() bool { return a.local.mode != nil && a.local.mode.GetUntracked() }

// NativeOptions registers the app-owned Android service control view. It does
// not execute a process or import desktop capabilities into the client.
func NativeOptions() []nsgo.Option {
	if !localRuntimeEnabled() {
		return nil
	}
	return []nsgo.Option{nsgo.Component(localRuntimeComponent, func(*core.NativeContext) core.NativeComponent { return localRuntimeView{} })}
}

type localRuntimeView struct{}

func (localRuntimeView) View() any           { return "dev.nsgo.pideckv2.runtime.RuntimeControlView" }
func (localRuntimeView) SetProp(string, any) {}
func (localRuntimeView) Command(string, any) {}
func (localRuntimeView) Close()              {}

func (a *mobileApp) localRuntimeBridge() core.Node {
	return core.Native{Component: localRuntimeComponent, TestID: "mobile-runtime-bridge", Style: core.Style{Width: core.Pt(1), Height: core.Pt(1)},
		PropsFunc: func() map[string]any { return map[string]any{"request": a.local.request.Get()} },
		OnEvent: func(name string, data any) {
			if name != "onRuntime" {
				return
			}
			args, ok := data.([]any)
			if !ok || len(args) != 1 {
				return
			}
			raw, ok := args[0].(string)
			if !ok || len(raw) > 32768 {
				return
			}
			var status localRuntimeStatus
			if json.Unmarshal([]byte(raw), &status) == nil {
				a.applyLocalRuntime(status)
			}
		},
		OnError: func(err error) { a.local.state.Set(localRuntimeStatus{Error: err.Error()}) },
	}
}

func (a *mobileApp) applyLocalRuntime(status localRuntimeStatus) {
	previous := a.local.state.GetUntracked()
	if status.RequestID == a.local.sequence && status.RequestID > 0 {
		a.local.request.Set("")
	}
	a.local.state.Set(status)
	if previous.Ready && status.Available && !status.Ready && a.local.mode.GetUntracked() && a.connected.GetUntracked() {
		a.disconnect()
	}
	if a.usingLocalHost() && a.local.startNext && status.Available && !status.Busy {
		a.local.startNext = false
		if status.Installed && !status.Ready {
			a.localRuntimeAction("start", "")
		}
	}
	if !status.Ready || !a.local.mode.GetUntracked() || !a.local.connectNext || a.busy.GetUntracked() {
		return
	}
	a.local.connectNext = false
	address, token, err := parseRuntimeLink(status.Connection)
	if err != nil {
		a.err.Set(apptext.T("本机运行环境的连接链接无效。"))
		return
	}
	a.server.Set(address)
	a.token.Set(token)
	a.connect()
}

func (a *mobileApp) chooseLocalHost(local bool) {
	if a.local.mode.GetUntracked() != local {
		if local {
			a.local.remote = mobileRecent{Server: a.server.GetUntracked(), Token: a.token.GetUntracked()}
			a.local.project = a.initProject.GetUntracked()
		}
		a.disconnect()
		a.initProject.Set("")
		a.local.mode.Set(local)
		if !local {
			a.server.Set(a.local.remote.Server)
			a.token.Set(a.local.remote.Token)
			a.initProject.Set(a.local.project)
		}
	} else if a.connected.GetUntracked() || a.busy.GetUntracked() {
		a.disconnect()
		a.local.connectNext = false
		a.local.startNext = false
		a.saveLook()
		return
	}
	a.local.connectNext = local
	a.local.startNext = local
	if local {
		a.applyLocalRuntime(a.local.state.GetUntracked())
	}
	a.saveLook()
}

func (a *mobileApp) localRuntimeAction(action, content string) {
	status := a.local.state.GetUntracked()
	if !status.Available || (status.Busy && action != "stop") {
		return
	}
	if action == "stop" {
		a.local.connectNext = false
		a.local.startNext = false
		if a.local.mode.GetUntracked() {
			a.disconnect()
		}
	} else if action == "start" || action == "install" || action == "update" {
		a.local.startNext = false
		a.local.connectNext = a.local.mode.GetUntracked()
	}
	a.local.sequence++
	raw, _ := json.Marshal(struct {
		ID      int    `json:"id"`
		Action  string `json:"action"`
		Content string `json:"content,omitempty"`
	}{a.local.sequence, action, content})
	a.local.request.Set(string(raw))
}

func (a *mobileApp) localHostBar(cx *core.Scope) core.Node {
	return core.View{TestID: "mobile-host-modes", Style: core.Style{Direction: core.Row, Gap: 8, Padding: core.Symmetric(6, 16), PaddingEnv: core.EnvEdges{Top: core.EnvSafeArea}}, Children: []core.Node{
		ui.Button{Text: apptext.T("本机运行"), TestID: "mobile-host-local", Variant: ui.ButtonSecondary, OnPress: func() { a.chooseLocalHost(true) }},
		ui.Button{Text: apptext.T("远程连接"), TestID: "mobile-host-remote", Variant: ui.ButtonSecondary, OnPress: func() { a.chooseLocalHost(false) }},
	}}
}

func (a *mobileApp) localRuntimePage(cx *core.Scope) core.Node {
	colors := ui.ColorsOf(cx)
	return core.Scroll{TestID: "mobile-local-runtime", Style: ui.FillRest, Children: []core.Node{
		core.View{Style: core.Style{Padding: core.All(16), Gap: 12}, Children: []core.Node{
			ui.Text(apptext.T("本机运行"), 22, ui.Semibold, colors.Text),
			ui.Text(apptext.T("在这台手机上安装并运行 pi，无需电脑。云端模型仍需联网。"), 13, ui.Regular, colors.Muted),
			core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
				core.Show{When: func() bool { return a.local.state.Get().Busy }, Then: func(*core.Scope) core.Node {
					return viewkit.ActivityIndicator(viewkit.PanelDetailIconSize, func() string { return apptext.T("进行中") }, "mobile-runtime-progress", nil)
				}},
				core.Text{TestID: "mobile-runtime-status", ContentFunc: func() string { return a.local.state.Get().Status },
					Style: core.Style{MinWidth: core.Pt(0), FlexShrink: 1}},
			}},
			core.Text{TestID: "mobile-runtime-error", ContentFunc: func() string {
				if value := a.local.state.Get().Error; value != "" {
					return value
				}
				return a.err.Get()
			}, StyleFunc: ui.Colored(colors.Muted)},
			core.Dynamic(func(cx *core.Scope) core.Node {
				status := a.local.state.Get()
				disabled := func() bool { s := a.local.state.Get(); return !s.Available || s.Busy }
				rows := []core.Node{}
				if !status.Installed {
					rows = append(rows, ui.Button{Text: apptext.T("安装本机环境"), TestID: "mobile-runtime-install", Disabled: disabled, OnPress: func() { a.localRuntimeAction("install", "") }})
				} else {
					rows = append(rows,
						ui.Button{Text: apptext.T("启动并连接"), TestID: "mobile-runtime-start", Disabled: disabled, OnPress: func() {
							if a.local.state.GetUntracked().Ready {
								a.local.connectNext = true
								a.applyLocalRuntime(a.local.state.GetUntracked())
							} else {
								a.localRuntimeAction("start", "")
							}
						}},
						ui.Button{Text: apptext.T("重新安装环境"), TestID: "mobile-runtime-update", Variant: ui.ButtonSecondary, Disabled: disabled, OnPress: func() { a.localRuntimeAction("update", "") }})
				}
				if status.Installed || status.Busy {
					rows = append(rows, ui.Button{Text: apptext.T("停止本机环境"), TestID: "mobile-runtime-stop", Variant: ui.ButtonSecondary, OnPress: func() { a.localRuntimeAction("stop", "") }})
				}
				rows = append(rows, ui.Button{Text: apptext.T("导入模型配置"), TestID: "mobile-runtime-models", Variant: ui.ButtonSecondary, Disabled: func() bool { return disabled() || a.local.state.Get().Ready }, OnPress: func() { a.importLocalConfiguration("models") }},
					ui.Button{Text: apptext.T("导入登录凭据"), TestID: "mobile-runtime-auth", Variant: ui.ButtonSecondary, Disabled: func() bool { return disabled() || a.local.state.Get().Ready }, OnPress: func() { a.importLocalConfiguration("auth") }})
				return core.View{Style: core.Style{Gap: 8}, Children: rows}
			}),
			core.Text{TestID: "mobile-runtime-log", ContentFunc: func() string { return a.local.state.Get().Diagnostic }, Style: core.Style{FontSize: 11}},
		}},
	}}
}

func (a *mobileApp) importLocalConfiguration(kind string) {
	a.cx.PickFiles(core.PickFilesOptions{Types: []string{"application/json"}, Limit: 1}, func(files []core.File, err error) {
		if err != nil || len(files) == 0 {
			return
		}
		gen := a.gen
		go func() {
			file, err := os.Open(files[0].Path)
			var data []byte
			if err == nil {
				data, err = io.ReadAll(io.LimitReader(file, 1024*1024+1))
				file.Close()
			}
			var object map[string]json.RawMessage
			valid := err == nil && len(data) <= 1024*1024 && json.Unmarshal(data, &object) == nil && object != nil
			a.cx.Post(func() {
				if gen != a.gen || !a.local.mode.GetUntracked() {
					return
				}
				if !valid {
					a.err.Set(apptext.T("配置文件无效或超过 1 MB。"))
					return
				}
				a.cx.ShowAlert(core.AlertConfig{Title: apptext.T("导入配置"), Message: apptext.T("替换本机环境中的配置文件？"), Cancelable: true, Actions: []core.AlertAction{{Label: apptext.T("取消")}, {Label: apptext.T("导入")}}}, func(index int) {
					if index == 1 && gen == a.gen && a.local.mode.GetUntracked() {
						a.localRuntimeAction(fmt.Sprintf("import_%s", kind), string(data))
					}
				})
			})
		}()
	})
}
