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

func TestProviderConnectionInputsKeepScaledTextAndEditing(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, embedded := range []bool{false, true} {
			for _, height := range []core.Points{640, 520} {
				t.Run(fmt.Sprintf("font%g/embedded=%t/height%g", scale, embedded, height), func(t *testing.T) {
					a, screen := welcomeLayoutFixture(t, scale, false, false)
					screen.Resize(960, height)
					const providerID = "scaled-fields-test"
					if err := writeProviderConfig(providerConfig{ID: providerID, API: "openai-completions", BaseURL: "https://before.example.invalid/v1", APIKey: "PROVIDER_FIELD_INITIAL_TEST_KEY"}, true); err != nil {
						t.Fatal(err)
					}
					onNativeUI(t, screen, a, func() {
						if embedded {
							a.openSettingsPane()
							a.openSettingsSection("models")
							a.providers.Set([]providerInfo{{ID: providerID, API: "openai-completions", Configured: true}})
							a.openProviderWorkspace(providerID, "connection")
						} else {
							a.openProviderDialog(providerID)
						}
					})
					screen.WaitUntil(5*time.Second, func() bool { return len(screen.QueryMounted("id:provider-base")) == 1 })
					const base = "https://edited.example.invalid/v1"
					const key = "PROVIDER_FIELD_EDITED_TEST_KEY"
					ids := make(map[string]uint64)
					for _, field := range []struct{ id, value string }{{"provider-base", base}, {"provider-key", key}} {
						selector := "id:" + field.id
						if embedded {
							revealEmbeddedProviderControl(t, screen, selector)
						} else {
							screen.ScrollIntoView(selector)
						}
						input := screen.Find(selector)
						ids[field.id] = uint64(input.ID)
						if content := input.Input.Content; content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
							t.Errorf("provider input clips its scaled text: id=%s content=%v scale=%g", field.id, content, scale)
						}
						viewport := screen.Find("id:provider-scroll").Bounds()
						bounds := input.Bounds()
						if bounds.Origin.Y < viewport.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
							t.Errorf("provider input cannot be fully revealed: id=%s bounds=%v viewport=%v", field.id, bounds, viewport)
						}
						screen.Clear(selector)
						screen.Type(selector, field.value)
						screen.Key("mod+end")
						const suffix = "-continued"
						screen.Type(selector, suffix)
						input = screen.Find(selector)
						if uint64(input.ID) != ids[field.id] || !input.Focused {
							t.Errorf("editing replaced the provider input or lost focus: id=%s", field.id)
						}
						if field.id == "provider-key" && ((scale == 2 && embedded && height == 520) || (scale == 1 && !embedded && height == 640)) {
							shot(screen, fmt.Sprintf("ui-audit/provider-inputs-font%g-embedded-%t-height%g", scale, embedded, height))
						}
					}
					onNativeUI(t, screen, a, func() {
						if a.providerBase.GetUntracked() != base+"-continued" || a.providerKeySig.GetUntracked() != key+"-continued" || !a.providerManagerState().dirty.GetUntracked() {
							t.Error("continued editing did not preserve both provider drafts")
						}
					})
					if t.Failed() {
						return
					}
					panel := "id:provider-dialog"
					if embedded {
						revealEmbeddedProviderControl(t, screen, "id:provider-save")
						panel = "id:settings-content"
					}
					settingsShellLabelFits(t, screen.Find("id:provider-save"), screen.Find(panel).Bounds())
					screen.Press("id:provider-save")
					screen.WaitUntil(5*time.Second, func() bool {
						var saved bool
						onNativeUI(t, screen, a, func() {
							h := a.providerManagerState()
							saved = !h.busy.GetUntracked() && !h.dirty.GetUntracked() && h.problem.GetUntracked() == ""
						})
						return saved
					})
					cfg, _, _, err := readProviderConnection(providerID)
					if err != nil || cfg.BaseURL != base+"-continued" || cfg.APIKey != key+"-continued" {
						t.Errorf("saving did not retain the edited connection values: err=%v", err)
					}
					for id, before := range ids {
						if inputs := screen.QueryMounted("id:" + id); len(inputs) != 1 || uint64(inputs[0].ID) != before {
							t.Errorf("saving replaced a provider input: id=%s", id)
						}
					}
				})
			}
		}
	}
}
