//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestSettingsActionsFitNarrowContent(t *testing.T) {
	// A 960-point window with the default 292-point project sidebar leaves
	// 428 points after the settings rail and its horizontal content insets.
	for _, lang := range []string{"zh-CN", "en-US", "fr-FR", "ru-RU"} {
		for _, width := range []core.Points{428, 720} {
			for _, area := range []string{"mcp", "connection", "model", "advanced", "usage", "agent"} {
				t.Run(fmt.Sprintf("%s/%.0f/%s", lang, width, area), func(t *testing.T) {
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
							inset = 16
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
							selectors = []string{"id:agent-field-id", "id:agent-field-name", "id:agent-field-desc", "id:agent-field-prompt", "id:agent-save"}
							inset = 16
							return a.agentManagementEditor()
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
							selectors = append(selectors, "id:provider-model-cancel", "id:provider-model-save")
						case "advanced":
							h.tab.Set("models")
							h.modelAdvancedOpen.Set(true)
							selectors = append(selectors, "id:provider-model-advanced-cancel", "id:provider-model-advanced-save")
						case "usage":
							h.tab.Set("usage")
							selectors = append(selectors, "id:provider-usage-save")
						}
						return a.providerDialogFooter(cx)
					}, nsgotest.Size(width, 640))
					screen.Settle()
					var controls []core.Bounds
					for _, selector := range selectors {
						bounds := screen.Find(selector).Bounds()
						if bounds.Size.Width <= 0 || bounds.Origin.X < 0 || bounds.Origin.X+bounds.Size.Width > width-inset+1 {
							t.Errorf("%s escapes the content width %.0f: %v", selector, width, bounds)
						}
						if bounds.Origin.Y < 0 || bounds.Origin.Y+bounds.Size.Height > 640 || bounds.Size.Height <= 0 {
							t.Errorf("%s is not vertically reachable: %v", selector, bounds)
						}
						for _, previous := range controls {
							if paneControlsOverlap(previous, bounds) {
								t.Errorf("settings controls overlap: %v and %v", previous, bounds)
							}
						}
						controls = append(controls, bounds)
					}
					if lang == "fr-FR" && width == 428 && (area == "mcp" || area == "advanced") {
						shot(screen, "ui-audit/settings-actions-"+area)
					}
				})
			}
		}
	}
}
