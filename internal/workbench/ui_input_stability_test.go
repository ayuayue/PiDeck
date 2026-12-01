//go:build !js && !android && !ios

package workbench

import (
	"reflect"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base/textview"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

// A field must keep its native identity, focus and selection while its results
// or surrounding status change. Retyping through a selector alone hides remounts.
func checkInputNodeStability(t *testing.T, screen *nsgotest.App, selector, text string, refresh func()) {
	t.Helper()
	screen.Focus(selector)
	id := screen.Find(selector).ID
	screen.Clear(selector)
	for _, r := range text {
		screen.Type(selector, string(r))
		field := screen.Find(selector)
		if field.ID != id || !field.Focused {
			t.Fatalf("%s remounted or lost focus while typing: id=%v, want=%v, focused=%v", selector, field.ID, id, field.Focused)
		}
	}
	screen.Select(selector, 1, 3)
	selection := screen.Find(selector).Selection
	screen.Post(refresh)
	screen.Settle()
	field := screen.Find(selector)
	if field.ID != id || !field.Focused || field.Selection != selection || field.Text != text {
		t.Fatalf("%s changed during refresh: id=%v/%v, focused=%v, selection=%+v/%+v, text=%q/%q",
			selector, field.ID, id, field.Focused, field.Selection, selection, field.Text, text)
	}
	// Type appends in the headless driver; selection preservation is checked
	// above, before this next edit deliberately moves the caret to the end.
	screen.Type(selector, "9")
	if got, want := screen.Find(selector).Text, text+"9"; got != want {
		t.Fatalf("%s lost the next edit: text=%q, want=%q", selector, got, want)
	}
	if field := screen.Find(selector); field.ID != id || !field.Focused {
		t.Fatalf("%s remounted while continuing to type: id=%v/%v, focused=%v", selector, field.ID, id, field.Focused)
	}
}

func TestInputNodeStabilitySearches(t *testing.T) {
	t.Run("files", func(t *testing.T) {
		a, screen := startFileSearchFixture(t, t.TempDir())
		checkInputNodeStability(t, screen, "id:file-search-input", "alpha", func() {
			a.fileSearchBusy.Set(true)
			a.fileSearchRev.Update(func(n int) int { return n + 1 })
		})
	})
	t.Run("favorites", func(t *testing.T) {
		a, screen := startFavoriteFixture(t)
		checkInputNodeStability(t, screen, "id:favorite-search", "saved", func() {
			a.favKind.Set(favoriteReply)
			a.favRev.Update(func(n int) int { return n + 1 })
		})
	})
	t.Run("chat", func(t *testing.T) {
		var a *app
		var s *session
		screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
			a = &app{cx: cx, activeID: core.NewSignal(cx, ""), chatFindOpen: core.NewSignal(cx, true),
				chatFindText: core.NewSignal(cx, ""), chatSearch: textview.NewSearch(cx)}
			s = &session{turns: core.NewSignalFunc(cx, []turn{{ID: "first", Prompt: "alpha"}}, nil)}
			return core.View{Style: ui.FillRest, Children: []core.Node{a.chatFindBar(s)}}
		}, nsgotest.Size(1000, 750))
		checkInputNodeStability(t, screen, "id:chat-find-input", "alpha", func() {
			s.turns.Set([]turn{{ID: "first", Prompt: "alpha"}, {ID: "second", Prompt: "alpha again"}})
		})
	})
	t.Run("prompts", func(t *testing.T) {
		var a *app
		screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
			a = &app{cx: cx, chatWidthPctSig: core.NewSignal(cx, chatWidthPctDefault),
				prompts:    core.NewSignalFunc(cx, []promptItem{{ID: "first", Title: "alpha", Body: "body"}}, nil),
				promptOpen: core.NewSignal(cx, true), promptQuery: core.NewSignal(cx, ""),
				promptCat: core.NewSignal(cx, ""), promptWindow: core.NewSignal(cx, 80), promptLoading: core.NewSignal(cx, false)}
			return a.promptDialog()
		}, nsgotest.Size(1100, 760))
		checkInputNodeStability(t, screen, "id:prompt-search", "alpha", func() {
			a.prompts.Set([]promptItem{{ID: "second", Title: "alpha again", Body: "body", Category: "new"}})
		})
	})
	t.Run("fetched-models", func(t *testing.T) {
		var a *app
		screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
			a = &app{cx: cx, providerModelQuery: core.NewSignal(cx, ""), providerModelWriteBusy: core.NewSignal(cx, false),
				providerFetchedSelected: core.NewSignalFunc(cx, map[string]bool{}, nil)}
			return a.fetchedModelPicker(providerInfo{ID: "fixture"}, []modelConfig{{ID: "alpha"}, {ID: "beta"}})
		}, nsgotest.Size(1000, 750))
		checkInputNodeStability(t, screen, "id:provider-fetched-filter-fixture", "alpha", func() {
			a.providerFetchedSelected.Set(map[string]bool{"alpha": true})
			a.providerManagerState().fetchedLimit.Set(60)
		})
	})
}

func TestInputNodeStabilityGitDialogs(t *testing.T) {
	for _, selector := range []string{"git-remote-name", "git-remote-url", "git-tag-name"} {
		t.Run(selector, func(t *testing.T) {
			var a *app
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = &app{cx: cx, git: newGitRepo(cx), chatWidthPctSig: core.NewSignal(cx, chatWidthPctDefault),
					gitRemotesOpen: core.NewSignal(cx, true), gitTagsOpen: core.NewSignal(cx, true),
					gitRemoteName: core.NewSignal(cx, ""), gitRemoteURL: core.NewSignal(cx, ""), gitTagText: core.NewSignal(cx, "")}
				if selector == "git-tag-name" {
					return a.gitTagsDialog()
				}
				return a.gitRemotesDialog()
			}, nsgotest.Size(1000, 750))
			checkInputNodeStability(t, screen, "id:"+selector, "alpha", func() {
				a.git.state.Set(gitState{Tags: []string{"v1", "v2"}, Remotes: []gitRemote{
					{Name: "origin", URL: "https://example.com/one.git"}, {Name: "backup", URL: "https://example.com/two.git"},
				}})
				a.git.busy.Set("refresh")
			})
		})
	}
}

func TestInputNodeStabilityRemoteSettings(t *testing.T) {
	for _, selector := range []string{"remote-easytier-ip", "remote-public-url", "remote-relay-url", "remote-port"} {
		t.Run(selector, func(t *testing.T) {
			st, err := newStore(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			var a *app
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = &app{cx: cx, st: st, cfg: st.config(), settingsRev: core.NewSignal(cx, 0), reduceEffects: core.NewSignal(cx, false)}
				a.remote = newRemoteHost(a)
				return a.settingsRemote()
			}, nsgotest.Size(1100, 2400))
			field := "id:" + selector
			if selector == "remote-port" {
				field += " >> role:spinbutton"
			}
			checkInputNodeStability(t, screen, field, "12345", func() {
				a.remote.state.Update(func(v remoteView) remoteView {
					v.Detecting = true
					v.LAN = []remoteLANAddress{{Address: "192.168.1.2", Interface: "fixture"}}
					v.RelayOn = true
					v.Relay = remoteChannel{Address: "wss://relay.example.invalid"}
					return v
				})
			})
			refresh := screen.WaitFor("id:remote-refresh", 5*time.Second)
			if !refresh.Props.Busy {
				t.Fatal("network detection did not mark its button busy")
			}
			screen.WaitFor("id:remote-relay-progress", 5*time.Second)
			screen.Post(func() {
				a.remote.state.Update(func(v remoteView) remoteView {
					v.Detecting = false
					v.Relay.Ready = true
					return v
				})
			})
			screen.WaitForGone("id:remote-relay-progress", 5*time.Second)
			if screen.Find("id:remote-refresh").Props.Busy {
				t.Fatal("network detection left its button busy")
			}
			if selector == "remote-port" {
				id := screen.Find(field).ID
				screen.Submit(field)
				screen.Post(func() {
					a.remote.state.Update(func(v remoteView) remoteView { v.Port = 5012; return v })
				})
				screen.Settle()
				if got := screen.Find(field); got.ID != id || got.Text != "5012" {
					t.Fatalf("port field retained an old snapshot: id=%v/%v, text=%q", got.ID, id, got.Text)
				}
			}
		})
	}
}

func TestInputNodeStabilityPromptImport(t *testing.T) {
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = &app{cx: cx, chatWidthPctSig: core.NewSignal(cx, chatWidthPctDefault),
			promptImportOpen: core.NewSignal(cx, true), promptImportURL: core.NewSignal(cx, ""),
			promptImportBusy: core.NewSignal(cx, false), promptImportErr: core.NewSignal(cx, "")}
		return a.promptImportDialog()
	}, nsgotest.Size(1000, 750))
	const selector = "id:prompt-import-url"
	checkInputNodeStability(t, screen, selector, "alpha", func() {
		a.promptImportErr.Set("fixture validation error")
	})
	screen.Select(selector, 1, 3)
	before := screen.Find(selector)
	id, selection := before.ID, before.Selection
	screen.Post(func() { a.promptImportBusy.Set(true) })
	screen.Settle()
	if screen.Enabled("id:prompt-import-go") || !screen.Find(selector).Input.Readonly {
		t.Fatal("import action or field remained editable while busy")
	}
	screen.Key("x")
	if field := screen.Find(selector); field.ID != id || field.Selection != selection || field.Text != before.Text {
		t.Fatalf("busy import changed the field: id=%v/%v, selection=%+v/%+v, text=%q/%q", field.ID, id, field.Selection, selection, field.Text, before.Text)
	}
	screen.Post(func() {
		a.promptImportBusy.Set(false)
		a.promptImportErr.Set("fixture import failed")
	})
	screen.Settle()
	if field := screen.Find(selector); field.ID != id || !field.Focused || field.Selection != selection {
		t.Fatalf("import error remounted the field: id=%v/%v, focused=%v, selection=%+v/%+v", field.ID, id, field.Focused, field.Selection, selection)
	}
	if !screen.Enabled("id:prompt-import-go") || !screen.Exists("text:fixture import failed") {
		t.Fatal("failed import did not show its error and enable retry")
	}
}

func TestInputNodeStabilityThemeAndLanguage(t *testing.T) {
	for _, kind := range []string{"files", "favorites"} {
		t.Run(kind, func(t *testing.T) {
			apptext.SetLanguage(apptext.LangZhCN)
			t.Cleanup(func() { apptext.SetLanguage(apptext.LangZhCN) })
			var a *app
			var screen *nsgotest.App
			selector, label := "id:file-search-input", "关键词"
			if kind == "files" {
				a, screen = startFileSearchFixture(t, t.TempDir())
			} else {
				a, screen = startFavoriteFixture(t)
				selector, label = "id:favorite-search", "搜索收藏"
			}
			screen.Post(func() { a.cx.SetTheme(viewkit.Theme()) })
			screen.Settle()
			screen.Focus(selector)
			screen.Type(selector, "alpha")
			screen.Select(selector, 1, 3)
			before := screen.Find(selector)
			id, selection, background := before.ID, before.Selection, before.Style.Background
			screen.Post(func() {
				apptext.SetLanguage(apptext.LangEnUS)
				a.langRev.Update(func(n int) int { return n + 1 })
			})
			screen.SetEnvironment(core.Environment{Dark: true})
			screen.Settle()
			field := screen.Find(selector)
			if field.ID != id || !field.Focused || field.Selection != selection {
				t.Fatalf("%s remounted on appearance/language change: id=%v/%v, focused=%v, selection=%+v/%+v", selector, field.ID, id, field.Focused, field.Selection, selection)
			}
			if got, want := field.Props.Label, apptext.T(label); got != want {
				t.Fatalf("%s kept its previous language: label=%q, want=%q", selector, got, want)
			}
			if reflect.DeepEqual(field.Style.Background, background) {
				t.Fatalf("%s kept its light background in dark appearance", selector)
			}
		})
	}
}

func TestInputNodeStabilityPluginSettings(t *testing.T) {
	st, err := newStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { waitPluginConfigWrites(t) })
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		p := plugin{ID: "fixture", Contributes: pluginContrib{Settings: []pluginSetting{{Key: "text", Label: "Text", Type: "string"}}}}
		normalizePlugin(&p)
		a = &app{cx: cx, st: st, cfg: st.config(), settingsRev: core.NewSignal(cx, 0), plugins: core.NewSignalFunc(cx, []plugin{p}, nil)}
		// Match the settings page's revision subscription: typing must not
		// invalidate the owner that contains the input.
		return core.Dynamic(func(*core.Scope) core.Node {
			a.settingsTick()
			return a.pluginSettingControl(p, p.Contributes.Settings[0])
		})
	})
	checkInputNodeStability(t, screen, "id:plugin-setting-fixture-text", "alpha", func() {})
	waitPluginConfigSaved(t, screen, st)
}
