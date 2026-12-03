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

func TestProviderModelInputsKeepScaledTextAndSavedDraft(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, embedded := range []bool{false, true} {
			for _, height := range []core.Points{640, 520} {
				t.Run(fmt.Sprintf("font%g/embedded=%t/height%g", scale, embedded, height), func(t *testing.T) {
					a, screen := welcomeLayoutFixture(t, scale, false, false)
					screen.Resize(960, height)
					const providerID, modelID = "model-fields-test", "layout-model"
					original := modelConfig{ID: modelID, Name: "Modèle avant modification", ContextWindow: 32768, MaxTokens: 1024}
					if err := writeProviderConfig(providerConfig{ID: providerID, API: "openai-completions", BaseURL: "https://example.invalid/v1", Models: []modelConfig{original}}, true); err != nil {
						t.Fatal(err)
					}
					onNativeUI(t, screen, a, func() {
						if embedded {
							a.openSettingsPane()
							a.openSettingsSection("models")
							a.providers.Set([]providerInfo{{ID: providerID, API: "openai-completions", Configured: true, Models: []modelConfig{original}}})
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
					onNativeUI(t, screen, a, func() { a.editProviderModel(original) })
					screen.WaitUntil(5*time.Second, func() bool { return len(screen.QueryMounted("id:provider-model-id")) == 1 })
					viewports := screen.QueryMounted("id:provider-scroll")
					if len(viewports) != 1 || viewports[0].Bounds().Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
						if len(viewports) == 1 {
							t.Fatalf("model editor cannot show one scaled input line: viewport=%v scale=%g", viewports[0].Bounds(), scale)
						}
						t.Fatalf("model editor scroll viewport count = %d; want 1", len(viewports))
					}
					fields := []struct{ id, value string }{
						{"provider-model-id", modelID}, {"provider-model-name", "Modèle après modification"},
						{"provider-model-context", "65536"}, {"provider-model-max", "4096"},
						{"provider-model-cost-in", "1.25"}, {"provider-model-cost-out", "2.5"},
						{"provider-model-cost-read", "0.125"}, {"provider-model-cost-write", "0.25"},
					}
					ids := make(map[string]uint64)
					reveal := func(selector string) {
						if embedded {
							revealEmbeddedProviderControl(t, screen, selector)
							// The nearest form scroller can already contain the field while
							// the outer settings page still needs to be scrolled into place.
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
					for i, field := range fields {
						if i == 4 {
							reveal("id:provider-model-advanced")
							screen.Press("id:provider-model-advanced")
						}
						selector := "id:" + field.id
						reveal(selector)
						input := screen.Find(selector)
						ids[field.id] = uint64(input.ID)
						if content := input.Input.Content; content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
							t.Errorf("model input clips its scaled text: id=%s content=%v scale=%g", field.id, content, scale)
						}
						viewport, bounds := screen.Find("id:provider-scroll").Bounds(), input.Bounds()
						if bounds.Origin.Y < viewport.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
							t.Errorf("model input cannot be fully revealed: id=%s bounds=%v viewport=%v", field.id, bounds, viewport)
						}
						if embedded {
							page := screen.Find("id:settings-content").Bounds()
							if bounds.Origin.Y < page.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > page.Origin.Y+page.Size.Height+1 {
								t.Errorf("model input escapes its settings page: id=%s bounds=%v page=%v", field.id, bounds, page)
							}
						}
						screen.Clear(selector)
						screen.Type(selector, field.value)
						if field.id == "provider-model-name" {
							screen.Key("mod+end")
							screen.Type(selector, " suite")
						}
						if input = screen.Find(selector); uint64(input.ID) != ids[field.id] || !input.Focused {
							t.Errorf("editing replaced the model input or lost focus: id=%s", field.id)
						}
					}
					for id, before := range ids {
						if inputs := screen.QueryMounted("id:" + id); len(inputs) != 1 || uint64(inputs[0].ID) != before {
							t.Errorf("expanding price options replaced an edited model input: id=%s", id)
						}
					}
					before, _, _, err := readProviderConnection(providerID)
					if err != nil || len(before.Models) != 1 || before.Models[0].Name != original.Name {
						t.Fatalf("editing changed the persisted model before saving: err=%v", err)
					}
					if t.Failed() {
						return
					}
					if scale == 2 && embedded && height == 520 {
						shot(screen, "ui-audit/provider-model-fields-font2-embedded-true-height520")
					}
					panel := "id:provider-dialog"
					if embedded {
						reveal("id:provider-model-save")
						panel = "id:settings-content"
					}
					settingsShellLabelFits(t, screen.Find("id:provider-model-save"), screen.Find(panel).Bounds())
					if (scale == 2 && embedded && height == 520) || (scale == 1 && !embedded && height == 640) {
						shot(screen, fmt.Sprintf("ui-audit/provider-model-inputs-font%g-embedded-%t-height%g", scale, embedded, height))
					}
					screen.Press("id:provider-model-save")
					screen.WaitUntil(5*time.Second, func() bool {
						var saved bool
						onNativeUI(t, screen, a, func() {
							h := a.providerManagerState()
							saved = !h.busy.GetUntracked() && !h.modelForm.GetUntracked() && h.problem.GetUntracked() == ""
						})
						return saved
					})
					cfg, _, _, err := readProviderConnection(providerID)
					if err != nil || len(cfg.Models) != 1 {
						t.Fatalf("saved model count = %d; want 1, err=%v", len(cfg.Models), err)
					}
					got := cfg.Models[0]
					if got.ID != modelID || got.Name != "Modèle après modification suite" || got.ContextWindow != 65536 || got.MaxTokens != 4096 || got.Cost != (modelCost{Input: 1.25, Output: 2.5, CacheRead: 0.125, CacheWrite: 0.25}) {
						t.Errorf("saving did not retain all edited model values: got=%+v", got)
					}
				})
			}
		}
	}
}
