//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestSettingsButtonKeepsKeyboardAndBusyState(t *testing.T) {
	var a *app
	var busy, disabled *core.Signal[bool]
	calls := 0
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = &app{cx: cx}
		busy, disabled = core.NewSignal(cx, false), core.NewSignal(cx, false)
		return viewkit.WrappingButton(ui.Button{Text: "Save this long settings label without clipping", TestID: "wrapped-settings-action",
			Busy: busy.Get, Disabled: disabled.Get, OnPress: func() { calls++ }})
	}, nsgotest.Size(240, 360), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: 2}))
	screen.Key("Tab")
	screen.Key("Enter")
	id := screen.Find("id:wrapped-settings-action").ID
	onNativeUI(t, screen, a, func() { busy.Set(true) })
	screen.Key("Enter")
	onNativeUI(t, screen, a, func() {
		if calls != 1 {
			t.Fatalf("busy keyboard press started another operation: calls=%d", calls)
		}
		busy.Set(false)
	})
	// Busy controls can leave the tab order; return by keyboard once enabled.
	screen.Key("Tab")
	screen.Key("Enter")
	if node := screen.Find("id:wrapped-settings-action"); node.ID != id || !node.Focused {
		t.Fatal("busy publication replaced or blurred the keyboard action")
	}
	onNativeUI(t, screen, a, func() {
		if calls != 2 {
			t.Fatalf("keyboard action did not resume after busy cleared: calls=%d", calls)
		}
		disabled.Set(true)
	})
	if screen.Enabled("id:wrapped-settings-action") {
		t.Fatal("disabled settings action still accepts input")
	}
}

func TestSettingsActionsFitNarrowContent(t *testing.T) {
	// A 960-point window with the default 292-point project sidebar leaves
	// 428 points after the settings rail and its horizontal content insets.
	for _, lang := range []string{"zh-CN", "en-US", "fr-FR", "ru-RU"} {
		for _, scale := range []float32{1, 2} {
			for _, width := range []core.Points{428, 720} {
				for _, area := range []string{"mcp", "connection", "model", "advanced", "usage", "agent"} {
					t.Run(fmt.Sprintf("%s/%.0fx/%.0f/%s", lang, scale, width, area), func(t *testing.T) {
						previousLang := apptext.CurrentLanguage()
						apptext.SetLanguage(lang)
						t.Cleanup(func() { apptext.SetLanguage(previousLang) })
						var selectors []string
						inset := core.Points(0)
						screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
							a := &app{cx: cx, langRev: core.NewSignal(cx, 0)}
							if area == "mcp" {
								ws := &workspace{Path: "C:/layout-fixture", Target: localTarget}
								a.activeWS = core.NewSignal(cx, projectWireKey(ws))
								a.workspaces = core.NewSignalFunc(cx, []*workspace{ws}, nil)
								a.cfg.TrustedProjects = []string{trustKey(ws)}
								a.mcpServers = core.NewSignalFunc(cx, []mcpServer{}, nil)
								a.mcpBusy = core.NewSignal(cx, false)
								a.mcpErr = core.NewSignal(cx, "")
								selectors = []string{"id:mcp-add", "id:mcp-edit-json", "id:mcp-edit-project-json", "text:" + apptext.T("刷新")}
								inset = viewkit.PanelInset
								return a.settingsMCP()
							}
							if area == "agent" {
								a.agentEditID = core.NewSignal(cx, "")
								a.agentEditKey = core.NewSignal(cx, "layout-agent")
								a.agentEditName = core.NewSignal(cx, "Long agent name for the narrow settings form")
								a.agentEditDesc = core.NewSignal(cx, "Long description for the narrow settings form")
								a.agentEditPrompt = core.NewSignal(cx, "Agent prompt")
								a.agentManageErr = core.NewSignal(cx, "")
								a.agentWriting = core.NewSignal(cx, false)
								selectors = []string{"id:agent-field-name", "id:agent-field-desc", "id:agent-field-prompt", "id:agent-cancel", "id:agent-save"}
								inset = viewkit.PanelInset
								return a.agentFormDialog()
							}
							h := a.providerManagerState()
							h.dirty.Set(true)
							selectors = []string{"id:provider-cancel", "text:" + apptext.T("有未保存的更改")}
							switch area {
							case "connection":
								selectors = append(selectors, "id:provider-save")
							case "model":
								h.tab.Set("models")
								h.modelForm.Set(true)
								selectors = append(selectors, "id:provider-model-cancel", "id:provider-model-save", "id:provider-model-editor-id")
							case "advanced":
								h.tab.Set("models")
								h.modelAdvancedOpen.Set(true)
								h.modelAdvanced = &providerModelAdvancedForm{id: strings.Repeat("layout-model-", 8)}
								selectors = append(selectors, "id:provider-model-advanced-cancel", "id:provider-model-advanced-save", "id:provider-model-editor-id")
							case "usage":
								h.tab.Set("usage")
								selectors = append(selectors, "id:provider-usage-save")
							}
							if area == "model" || area == "advanced" {
								a.providerModelEditing = core.NewSignal(cx, strings.Repeat("layout-model-", 8))
								return core.View{Style: core.Style{Gap: viewkit.PanelGap}, Children: []core.Node{a.providerModelEditorHeader(cx), a.providerDialogFooter(cx)}}
							}
							return a.providerDialogFooter(cx)
						}, nsgotest.Size(width, 640), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: lang}))
						screen.Settle()
						var controls []core.Bounds
						for _, selector := range selectors {
							if area == "agent" && strings.HasPrefix(selector, "id:agent-field-") {
								screen.ScrollIntoView(selector)
							}
							control := screen.Find(selector)
							bounds := control.Bounds()
							if bounds.Size.Width <= 0 || bounds.Origin.X < 0 || bounds.Origin.X+bounds.Size.Width > width-inset+1 {
								t.Errorf("%s escapes the content width %.0f: %v", selector, width, bounds)
							}
							if bounds.Origin.Y < 0 || bounds.Origin.Y+bounds.Size.Height > 640 || bounds.Size.Height <= 0 {
								t.Errorf("%s is not vertically reachable: %v", selector, bounds)
							}
							if strings.HasPrefix(selector, "id:agent-field-") {
								if control.Input.Content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
									t.Errorf("%s clips a scaled input line: content=%v scale=%v", selector, control.Input.Content, scale)
								}
								viewport := screen.Find("id:agent-editor-scroll").Bounds()
								if bounds.Origin.Y < viewport.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
									t.Errorf("%s cannot be fully revealed in its form: input=%v viewport=%v", selector, bounds, viewport)
								}
								// Fields move through a scrolling body; footer actions stay fixed.
								continue
							}
							var checkText func(*nsgotest.View)
							checkText = func(node *nsgotest.View) {
								if len(node.Children) == 0 && node.Text != "" {
									text := node.Bounds()
									if text.Origin.X < bounds.Origin.X-1 || text.Origin.Y < bounds.Origin.Y-1 || text.Origin.X+text.Size.Width > bounds.Origin.X+bounds.Size.Width+1 || text.Origin.Y+text.Size.Height > bounds.Origin.Y+bounds.Size.Height+1 {
										t.Errorf("%s clips its label: control=%v text=%v", selector, bounds, text)
									}
								}
								for _, child := range node.Children {
									checkText(child)
								}
							}
							checkText(control)
							for _, previous := range controls {
								if paneControlsOverlap(previous, bounds) {
									t.Errorf("settings controls overlap: %v and %v", previous, bounds)
								}
							}
							controls = append(controls, bounds)
						}
						if lang == "fr-FR" && scale == 2 && width == 428 && (area == "mcp" || area == "advanced" || area == "agent") {
							shot(screen, "ui-audit/settings-large-font-"+area)
						}
					})
				}
			}
		}
	}
}
