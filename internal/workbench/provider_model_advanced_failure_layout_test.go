//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

func TestProviderModelAdvancedSaveFailureKeepsScaledDraftAndRetryReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, embedded := range []bool{false, true} {
			for _, failedFile := range []string{"models", "settings"} {
				t.Run(fmt.Sprintf("font%g/embedded=%t/file=%s", scale, embedded, failedFile), func(t *testing.T) {
					a, screen := welcomeLayoutFixture(t, scale, false, false)
					const providerID, modelID = "advanced-save-failure-test", "advanced-model"
					model := modelConfig{ID: modelID, Name: "Modèle avancé", ContextWindow: 262144, MaxTokens: 4096}
					other := modelConfig{ID: "unrelated-model", Name: "Modèle à préserver", ContextWindow: 8192, MaxTokens: 512}
					if err := writeProviderConfig(providerConfig{ID: providerID, API: "openai-completions", BaseURL: "https://example.invalid/v1", Models: []modelConfig{model, other}}, true); err != nil {
						t.Fatal(err)
					}
					if err := writeProviderConfig(providerConfig{ID: "unrelated", API: "openai-completions", BaseURL: "https://unrelated.example.invalid/v1", Models: []modelConfig{other}}, true); err != nil {
						t.Fatal(err)
					}
					original := modelAdvancedConfig{UserAgent: "OriginalAgent/1.0", ThinkingLevelMap: map[string]any{"high": "custom-high", "future": "wire"}, Tiers: []map[string]any{{"inputTokensAbove": float64(32768), "input": float64(1), "output": float64(2), "cacheRead": float64(0), "cacheWrite": float64(0), "future": "kept"}}}
					if err := writeModelAdvanced(providerID, modelID, original); err != nil {
						t.Fatal(err)
					}
					modelsPath, settingsPath := modelsJSONPath(), piSettingsPath()
					const originalSettings = `{"modelThinkingLevels":{"advanced-save-failure-test/advanced-model":"high","unrelated/model":"low"},"future":{"retained":true},"defaultThinkingLevel":"medium"}`
					if err := os.WriteFile(settingsPath, []byte(originalSettings), 0o600); err != nil {
						t.Fatal(err)
					}
					modelsBefore, err := os.ReadFile(modelsPath)
					if err != nil {
						t.Fatal(err)
					}
					otherBefore, _, _, err := readProviderConnection("unrelated")
					if err != nil {
						t.Fatal(err)
					}
					onNativeUI(t, screen, a, func() {
						if embedded {
							a.openSettingsPane()
							a.openSettingsSection("models")
							a.providers.Set([]providerInfo{{ID: providerID, API: "openai-completions", Configured: true, Models: []modelConfig{model, other}}})
							a.openProviderWorkspace(providerID, "models")
						} else {
							a.openProviderDialog(providerID)
							a.selectProviderTab("models")
						}
					})
					screen.WaitUntil(5*time.Second, func() bool {
						ready := false
						onNativeUI(t, screen, a, func() { ready = !a.providerManagerState().loading.GetUntracked() && len(a.providerModels) == 2 })
						return ready
					})
					onNativeUI(t, screen, a, func() { a.openProviderModelAdvanced(modelID) })
					screen.WaitUntil(5*time.Second, func() bool {
						ready := false
						onNativeUI(t, screen, a, func() {
							f := a.providerManagerState().modelAdvanced
							ready = f != nil && f.loaded && !f.loading.GetUntracked()
						})
						return ready
					})
					reveal := func(selector string) {
						if !embedded {
							screen.ScrollIntoView(selector)
							return
						}
						revealEmbeddedProviderControl(t, screen, selector)
						page, bounds := screen.Find("id:settings-content").Bounds(), screen.FindMounted(selector).Bounds()
						if bounds.Origin.Y < page.Origin.Y {
							screen.Scroll("id:settings-content", bounds.Origin.Y-page.Origin.Y-1)
						} else if bottom := bounds.Origin.Y + bounds.Size.Height; bottom > page.Origin.Y+page.Size.Height {
							screen.Scroll("id:settings-content", bottom-page.Origin.Y-page.Size.Height+1)
						}
					}
					reveal("id:provider-model-thinking-default")
					screen.Press("id:provider-model-thinking-default")
					screen.Press("id:provider-model-thinking-default-3")
					var selectedThinking string
					onNativeUI(t, screen, a, func() { selectedThinking = a.providerManagerState().modelAdvanced.thinking.GetUntracked() })
					if selectedThinking != "low" {
						t.Fatalf("the thinking selector did not retain the selected draft: got=%q", selectedThinking)
					}
					fields := []struct{ id, value string }{
						{"provider-model-user-agent", "RetryAgent/2.0"},
						{"provider-model-tier-0-inputTokensAbove", "65536"},
						{"provider-model-tier-0-input", "1.25"}, {"provider-model-tier-0-output", "2.5"},
						{"provider-model-tier-0-cacheRead", "0.125"}, {"provider-model-tier-0-cacheWrite", "0.25"},
					}
					ids := make(map[string]uint64)
					for _, field := range fields {
						selector := "id:" + field.id
						reveal(selector)
						screen.Clear(selector)
						screen.Type(selector, field.value)
						ids[field.id] = uint64(screen.Find(selector).ID)
					}
					before, err := os.ReadFile(modelsPath)
					if err != nil || !bytes.Equal(before, modelsBefore) {
						t.Fatalf("editing advanced fields changed models.json before saving: err=%v", err)
					}
					settingsBefore, err := os.ReadFile(settingsPath)
					if err != nil || string(settingsBefore) != originalSettings {
						t.Fatalf("selecting a thinking default changed settings.json before saving: err=%v", err)
					}
					blockedPath, restore := modelsPath, modelsBefore
					if failedFile == "settings" {
						blockedPath, restore = settingsPath, settingsBefore
					}
					if err := os.Remove(blockedPath); err != nil {
						t.Fatal(err)
					}
					if err := os.Mkdir(blockedPath, 0o700); err != nil {
						t.Fatal(err)
					}
					if embedded {
						reveal("id:provider-model-advanced-save")
					}
					screen.Press("id:provider-model-advanced-save")
					var problem string
					screen.WaitUntil(5*time.Second, func() bool {
						onNativeUI(t, screen, a, func() { problem = a.providerManagerState().modelAdvanced.problem.GetUntracked() })
						return problem != ""
					})
					onNativeUI(t, screen, a, func() {
						h := a.providerManagerState()
						f := h.modelAdvanced
						if h.busy.GetUntracked() || !h.modelAdvancedOpen.GetUntracked() || !h.modelDirty.GetUntracked() || !f.dirty.GetUntracked() || f.thinking.GetUntracked() != "low" || h.embedded.GetUntracked() != embedded {
							t.Error("the failed advanced save cleared its draft or changed the editor surface")
						}
					})
					for _, field := range fields {
						if inputs := screen.QueryMounted("id:" + field.id); len(inputs) != 1 || uint64(inputs[0].ID) != ids[field.id] || inputs[0].Text != field.value {
							t.Errorf("the failed advanced save replaced or cleared an input: id=%s", field.id)
						}
					}
					if info, err := os.Stat(blockedPath); err != nil || !info.IsDir() {
						t.Errorf("the failed save replaced its blocked file target: err=%v", err)
					}
					assertAdvanced := func(agent string) {
						t.Helper()
						got, err := readModelAdvanced(providerID, modelID)
						if err != nil || got.UserAgent != agent || len(got.Tiers) != 1 || got.ThinkingLevelMap["high"] != "custom-high" || got.ThinkingLevelMap["future"] != "wire" {
							t.Fatalf("advanced save lost its draft or unrelated thinking mappings: got=%+v err=%v", got, err)
						}
						for key, want := range map[string]float64{"inputTokensAbove": 65536, "input": 1.25, "output": 2.5, "cacheRead": 0.125, "cacheWrite": 0.25} {
							if value, ok := finiteNonnegativeNumber(got.Tiers[0][key]); !ok || value != want {
								t.Errorf("advanced save lost a tier value: %s=%v want=%v", key, got.Tiers[0][key], want)
							}
						}
						if got.Tiers[0]["future"] != "kept" {
							t.Error("advanced save discarded an unknown tier field")
						}
					}
					if failedFile == "settings" {
						if !strings.Contains(problem, apptext.T("模型高级配置已保存，但默认思考档位保存失败：%s", "")) || !strings.Contains(problem, "settings.json") {
							t.Errorf("the partial save did not explain which stage failed: %q", problem)
						}
						assertAdvanced(fields[0].value)
					} else {
						if !strings.Contains(problem, "models.json") || strings.Contains(problem, apptext.T("模型高级配置已保存，但默认思考档位保存失败：%s", "")) {
							t.Errorf("the failed models write was incorrectly reported as a partial save: %q", problem)
						}
						if raw, err := os.ReadFile(settingsPath); err != nil || !bytes.Equal(raw, settingsBefore) {
							t.Errorf("the failed models write changed thinking defaults: err=%v", err)
						}
					}
					panel := "id:provider-dialog"
					if embedded {
						panel = "id:settings-content"
					}
					for _, id := range []string{"provider-model-advanced-cancel", "provider-cancel", "provider-model-advanced-save"} {
						if embedded {
							reveal("id:" + id)
						}
						settingsShellLabelFits(t, screen.Find("id:"+id), screen.Find(panel).Bounds())
					}
					if viewport := screen.Find("id:provider-scroll").Bounds(); viewport.Size.Height < viewkit.PanelLineHeight*core.Points(scale) {
						t.Errorf("the advanced save failure consumed its editable viewport: viewport=%v", viewport)
					}
					reveal("id:provider-model-advanced-error")
					errorView := screen.Find("id:provider-model-advanced-error")
					viewport, bounds := screen.Find("id:provider-scroll").Bounds(), errorView.Bounds()
					if errorView.Text != problem || errorView.MaxLines != 0 || bounds.Size.Height < 11*core.Points(scale) || bounds.Origin.Y < viewport.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
						t.Errorf("the advanced save error is not fully readable: textMatches=%t maxLines=%d bounds=%v viewport=%v", errorView.Text == problem, errorView.MaxLines, bounds, viewport)
					}
					settingsShellLabelFits(t, errorView, screen.Find(panel).Bounds())
					if t.Failed() {
						return
					}
					if (scale == 2 && !embedded) || (scale == 1 && embedded) {
						shot(screen, fmt.Sprintf("ui-audit/provider-model-advanced-save-failure-font%g-embedded-%t-file-%s", scale, embedded, failedFile))
					}
					reveal("id:provider-model-user-agent")
					screen.Focus("id:provider-model-user-agent")
					screen.Key("mod+end")
					const suffix = " suite"
					screen.Type("id:provider-model-user-agent", suffix)
					if input := screen.Find("id:provider-model-user-agent"); uint64(input.ID) != ids[fields[0].id] || !input.Focused || input.Text != fields[0].value+suffix {
						t.Error("the advanced save failure did not retain continued editing")
					}
					if err := os.Remove(blockedPath); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(blockedPath, restore, 0o600); err != nil {
						t.Fatal(err)
					}
					if embedded {
						reveal("id:provider-model-advanced-save")
					}
					screen.Press("id:provider-model-advanced-save")
					screen.WaitUntil(5*time.Second, func() bool {
						saved := false
						onNativeUI(t, screen, a, func() {
							h := a.providerManagerState()
							saved = !h.busy.GetUntracked() && !h.modelAdvancedOpen.GetUntracked() && !h.modelDirty.GetUntracked() && h.modelAdvanced.problem.GetUntracked() == ""
						})
						return saved
					})
					assertAdvanced(fields[0].value + suffix)
					if level, err := readModelThinkingDefault(providerID, modelID); err != nil || level != "low" {
						t.Errorf("the retry lost its selected thinking default: level=%q err=%v", level, err)
					}
					var settings map[string]any
					raw, err := os.ReadFile(settingsPath)
					if err != nil || json.Unmarshal(raw, &settings) != nil {
						t.Fatalf("the retry did not retain readable pi settings: err=%v", err)
					}
					if levels, ok := settings["modelThinkingLevels"].(map[string]any); !ok || levels["unrelated/model"] != "low" || settings["defaultThinkingLevel"] != "medium" || !reflect.DeepEqual(settings["future"], map[string]any{"retained": true}) {
						t.Error("the retry changed unrelated pi settings")
					}
					otherAfter, _, _, err := readProviderConnection("unrelated")
					if err != nil || !reflect.DeepEqual(otherAfter, otherBefore) {
						t.Errorf("the retry changed another provider: err=%v", err)
					}
					cfg, _, _, err := readProviderConnection(providerID)
					if err != nil || len(cfg.Models) != 2 || !reflect.DeepEqual(cfg.Models[1], other) {
						t.Errorf("the retry changed another model: got=%+v err=%v", cfg.Models, err)
					}
					if len(screen.QueryMounted("id:provider-model-user-agent")) != 0 || len(screen.QueryMounted("id:provider-model-advanced-error")) != 0 {
						t.Error("the successful retry retained its advanced form or previous error")
					}
				})
			}
		}
	}
}
