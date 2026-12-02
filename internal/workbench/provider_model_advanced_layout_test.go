//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

func TestProviderModelAdvancedKeepsScaledFieldsAndSavedDraft(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, embedded := range []bool{false, true} {
			for _, height := range []core.Points{640, 520} {
				t.Run(fmt.Sprintf("font%g/embedded=%t/height%g", scale, embedded, height), func(t *testing.T) {
					a, screen := welcomeLayoutFixture(t, scale, false, false)
					screen.Resize(960, height)
					const providerID, modelID = "model-advanced-layout", "advanced-model"
					model := modelConfig{ID: modelID, Name: "Modèle avancé", ContextWindow: 262144, MaxTokens: 4096}
					if err := writeProviderConfig(providerConfig{ID: providerID, API: "openai-completions", BaseURL: "https://example.invalid/v1", Models: []modelConfig{model}}, true); err != nil {
						t.Fatal(err)
					}
					original := modelAdvancedConfig{UserAgent: "OriginalAgent/1.0", ThinkingLevelMap: map[string]any{"high": "custom-high", "future": "wire"}, Tiers: []map[string]any{{"inputTokensAbove": float64(32768), "input": float64(1), "output": float64(2), "cacheRead": float64(0), "cacheWrite": float64(0), "future": "kept"}}}
					if err := writeModelAdvanced(providerID, modelID, original); err != nil {
						t.Fatal(err)
					}
					if err := saveModelThinkingDefault(providerID, modelID, "high"); err != nil {
						t.Fatal(err)
					}
					onNativeUI(t, screen, a, func() {
						if embedded {
							a.openSettingsPane()
							a.openSettingsSection("models")
							a.providers.Set([]providerInfo{{ID: providerID, API: "openai-completions", Configured: true, Models: []modelConfig{model}}})
							a.openProviderWorkspace(providerID, "models")
						} else {
							a.openProviderDialog(providerID)
							a.selectProviderTab("models")
						}
					})
					screen.WaitUntil(5*time.Second, func() bool {
						var loaded bool
						onNativeUI(t, screen, a, func() { loaded = !a.providerManagerState().loading.GetUntracked() && len(a.providerModels) == 1 })
						return loaded
					})
					onNativeUI(t, screen, a, func() { a.openProviderModelAdvanced(modelID) })
					screen.WaitUntil(5*time.Second, func() bool {
						var loaded bool
						onNativeUI(t, screen, a, func() {
							f := a.providerManagerState().modelAdvanced
							loaded = f != nil && f.loaded && !f.loading.GetUntracked()
						})
						return loaded
					})
					viewports := screen.QueryMounted("id:provider-scroll")
					if len(viewports) != 1 || viewports[0].Bounds().Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
						if len(viewports) == 1 {
							t.Fatalf("advanced editor cannot show one scaled input line: viewport=%v scale=%g", viewports[0].Bounds(), scale)
						}
						t.Fatalf("advanced editor scroll viewport count = %d; want 1", len(viewports))
					}
					reveal := func(selector string) {
						if embedded {
							revealEmbeddedProviderControl(t, screen, selector)
							page, target := screen.Find("id:settings-content").Bounds(), screen.FindMounted(selector).Bounds()
							if target.Origin.Y < page.Origin.Y {
								screen.Scroll("id:settings-content", target.Origin.Y-page.Origin.Y-1)
							} else if bottom := target.Origin.Y + target.Size.Height; bottom > page.Origin.Y+page.Size.Height {
								screen.Scroll("id:settings-content", bottom-page.Origin.Y-page.Size.Height+1)
							}
						} else {
							screen.ScrollIntoView(selector)
						}
					}
					panel := "id:provider-dialog"
					if embedded {
						panel = "id:settings-content"
					}
					fields := []struct{ id, initial, value string }{
						{"provider-model-user-agent", "OriginalAgent/1.0", "LayoutAgent/2.0"},
						{"provider-model-tier-0-inputTokensAbove", "32768", "65536"},
						{"provider-model-tier-0-input", "1", "1.25"}, {"provider-model-tier-0-output", "2", "2.5"},
						{"provider-model-tier-0-cacheRead", "0", "0.125"}, {"provider-model-tier-0-cacheWrite", "0", "0.25"},
					}
					ids := make(map[string]uint64)
					for i, field := range fields {
						selector := "id:" + field.id
						reveal(selector)
						input := screen.Find(selector)
						ids[field.id] = uint64(input.ID)
						if input.Text != field.initial {
							t.Errorf("opening advanced settings lost a persisted field value: id=%s got=%q want=%q", field.id, input.Text, field.initial)
						}
						if content := input.Input.Content; content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
							t.Errorf("advanced input clips its scaled text: id=%s content=%v scale=%g", field.id, content, scale)
						}
						viewport, bounds := screen.Find("id:provider-scroll").Bounds(), input.Bounds()
						if bounds.Origin.Y < viewport.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
							t.Errorf("advanced input cannot be fully revealed: id=%s bounds=%v viewport=%v", field.id, bounds, viewport)
						}
						settingsShellLabelFits(t, input, screen.Find(panel).Bounds())
						screen.Clear(selector)
						screen.Type(selector, field.value)
						if i == 0 {
							screen.Key("mod+end")
							screen.Type(selector, " suite")
						}
						if input = screen.Find(selector); uint64(input.ID) != ids[field.id] || !input.Focused {
							t.Errorf("editing replaced the advanced input or lost focus: id=%s", field.id)
						}
					}
					for id, before := range ids {
						if inputs := screen.QueryMounted("id:" + id); len(inputs) != 1 || uint64(inputs[0].ID) != before {
							t.Errorf("editing another advanced field replaced an existing input: id=%s", id)
						}
					}
					for _, selector := range []string{"id:provider-model-thinking-default", "id:provider-model-tier-remove-0", "id:provider-model-tier-add"} {
						reveal(selector)
						settingsShellLabelFits(t, screen.Find(selector), screen.Find(panel).Bounds())
					}
					before, err := readModelAdvanced(providerID, modelID)
					if err != nil || before.UserAgent != original.UserAgent || len(before.Tiers) != 1 {
						t.Fatalf("editing changed the persisted advanced configuration before saving: got=%+v err=%v", before, err)
					}
					if threshold, ok := finiteNonnegativeNumber(before.Tiers[0]["inputTokensAbove"]); !ok || threshold != 32768 {
						t.Fatalf("editing changed the persisted tier threshold before saving: got=%v", before.Tiers[0]["inputTokensAbove"])
					}
					if t.Failed() {
						return
					}
					screen.Press("id:provider-model-tier-add")
					screen.WaitUntil(5*time.Second, func() bool { return len(screen.QueryMounted("id:provider-model-tier-1-inputTokensAbove")) == 1 })
					reveal("id:provider-model-tier-remove-1")
					settingsShellLabelFits(t, screen.Find("id:provider-model-tier-remove-1"), screen.Find(panel).Bounds())
					screen.Press("id:provider-model-tier-remove-1")
					screen.WaitUntil(5*time.Second, func() bool { return len(screen.QueryMounted("id:provider-model-tier-1-inputTokensAbove")) == 0 })
					for i, field := range fields {
						want := field.value
						if i == 0 {
							want += " suite"
						}
						if inputs := screen.QueryMounted("id:" + field.id); len(inputs) != 1 || inputs[0].Text != want {
							t.Errorf("adding and removing another tier lost the edited draft: id=%s want=%q", field.id, want)
						}
					}
					if scale == 2 && embedded && height == 520 {
						reveal("id:provider-model-tier-0-cacheWrite")
						shot(screen, "ui-audit/provider-model-advanced-fields-font2-embedded-true-height520")
					}
					if embedded {
						reveal("id:provider-model-advanced-save")
					}
					settingsShellLabelFits(t, screen.Find("id:provider-model-advanced-save"), screen.Find(panel).Bounds())
					if (scale == 2 && embedded && height == 520) || (scale == 1 && !embedded && height == 640) {
						shot(screen, fmt.Sprintf("ui-audit/provider-model-advanced-font%g-embedded-%t-height%g", scale, embedded, height))
					}
					screen.Press("id:provider-model-advanced-save")
					screen.WaitUntil(5*time.Second, func() bool {
						var saved bool
						onNativeUI(t, screen, a, func() {
							h := a.providerManagerState()
							saved = !h.busy.GetUntracked() && !h.modelAdvancedOpen.GetUntracked()
						})
						return saved
					})
					got, err := readModelAdvanced(providerID, modelID)
					if err != nil || got.UserAgent != "LayoutAgent/2.0 suite" || len(got.Tiers) != 1 || got.ThinkingLevelMap["high"] != "custom-high" || got.ThinkingLevelMap["future"] != "wire" {
						t.Fatalf("saving lost advanced values or unrelated thinking mappings: got=%+v err=%v", got, err)
					}
					for key, want := range map[string]float64{"inputTokensAbove": 65536, "input": 1.25, "output": 2.5, "cacheRead": 0.125, "cacheWrite": 0.25} {
						if value, ok := finiteNonnegativeNumber(got.Tiers[0][key]); !ok || value != want {
							t.Errorf("saved tier %s = %v; want %v", key, got.Tiers[0][key], want)
						}
					}
					if got.Tiers[0]["future"] != "kept" {
						t.Errorf("saving lost an unrelated tier field: got=%v", got.Tiers[0]["future"])
					}
					if level, err := readModelThinkingDefault(providerID, modelID); err != nil || level != "high" {
						t.Errorf("saving lost the model thinking default: level=%q err=%v", level, err)
					}
				})
			}
		}
	}
}
