package client

import (
	"errors"
	"net/url"
	"runtime"
	"strings"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/mobile"
)

// parseRuntimeLink accepts only the companion's fixed loopback endpoint. The
// outer URL is untrusted even when another installed app supplies it.
func parseRuntimeLink(raw string) (address, token string, err error) {
	invalid := errors.New("invalid local runtime link")
	if len(raw) > 4096 {
		return "", "", invalid
	}
	link, err := url.Parse(raw)
	if err != nil || link.Scheme != "pideck-v2" || link.Host != "runtime" || link.User != nil || link.Path != "" || link.Fragment != "" {
		return "", "", invalid
	}
	query, err := url.ParseQuery(link.RawQuery)
	if err != nil || len(query) != 2 || len(query["address"]) != 1 || len(query["token"]) != 1 {
		return "", "", invalid
	}
	address, token = query.Get("address"), query.Get("token")
	target, err := url.Parse(address)
	if err != nil || target.Scheme != "http" || target.Host != "127.0.0.1:18789" || target.User != nil || target.RawQuery != "" || target.Fragment != "" || (target.Path != "" && target.Path != "/") {
		return "", "", invalid
	}
	if len(token) < 32 || len(token) > 256 {
		return "", "", invalid
	}
	for _, c := range token {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return "", "", invalid
		}
	}
	return "http://127.0.0.1:18789", token, nil
}

func bindRuntimeLinks(a *mobileApp) {
	if webMode() || runtime.GOOS == "ios" {
		return
	}
	pending := false
	mobile.OnOpenLinks(a.cx, func(links []string) {
		for _, raw := range links {
			if !strings.HasPrefix(raw, "pideck-v2://runtime") {
				continue
			}
			address, token, err := parseRuntimeLink(raw)
			if err != nil {
				a.err.Set(apptext.T("本机运行环境的连接链接无效。"))
				continue
			}
			if pending || a.busy.GetUntracked() {
				continue
			}
			pending = true
			gen := a.gen
			a.cx.ShowAlert(core.AlertConfig{Title: apptext.T("连接本机运行环境"), Message: apptext.T("将连接这台手机上的 PiDeck Runtime。请确认运行器由你打开，且已完成启动。"), Cancelable: true,
				Actions: []core.AlertAction{{Label: apptext.T("取消")}, {Label: apptext.T("连接")}}}, func(index int) {
				a.cx.Post(func() {
					pending = false
					if index != 1 || gen != a.gen || a.busy.GetUntracked() {
						return
					}
					if a.connected.GetUntracked() {
						a.disconnect()
					}
					a.server.Set(address)
					a.token.Set(token)
					a.connect()
				})
			})
		}
	})
}

func (a *mobileApp) runtimeConnectView(cx *core.Scope) core.Node {
	if localRuntimeEnabled() && a.local.mode.Get() {
		return a.localRuntimePage(cx)
	}
	return a.connectView(cx)
}
