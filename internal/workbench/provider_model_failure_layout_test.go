//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

func TestProviderModelSaveFailureKeepsScaledDraftAndRetryReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, embedded := range []bool{false, true} {
			for _, height := range []core.Points{640, 520} {
				t.Run(fmt.Sprintf("font%g/embedded=%t/height%g", scale, embedded, height), func(t *testing.T) {
					a, screen := welcomeLayoutFixture(t, scale, false, false)
					screen.Resize(960, height)
					dir := os.Getenv("PIDECK_V2_PI_CONFIG")
					for range 7 {
						dir = filepath.Join(dir, "configuration-du-modele-au-chemin-long")
					}
					t.Setenv("PIDECK_V2_PI_CONFIG", dir)
					const providerID, modelID = "model-save-failure-test", "editable-model"
					originalModel := modelConfig{ID: modelID, Name: "Modèle avant modification", ContextWindow: 32768, MaxTokens: 1024}
					otherModel := modelConfig{ID: "unrelated-model", Name: "Modèle à préserver", ContextWindow: 8192, MaxTokens: 512}
					if err := writeProviderConfig(providerConfig{ID: providerID, API: "openai-completions", BaseURL: "https://example.invalid/v1", Models: []modelConfig{originalModel, otherModel}}, true); err != nil {
						t.Fatal(err)
					}
					path := modelsJSONPath()
					original, err := os.ReadFile(path)
					if err != nil {
						t.Fatal(err)
					}
					onNativeUI(t, screen, a, func() {
						if embedded {
							a.openSettingsPane()
							a.openSettingsSection("models")
							a.providers.Set([]providerInfo{{ID: providerID, API: "openai-completions", Configured: true, Models: []modelConfig{originalModel, otherModel}}})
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
					onNativeUI(t, screen, a, func() { a.editProviderModel(originalModel) })
					screen.WaitFor("id:provider-model-name", 5*time.Second)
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
					fields := []struct{ id, value string }{
						{"provider-model-id", modelID}, {"provider-model-name", "Modèle après modification"},
						{"provider-model-context", "65536"}, {"provider-model-max", "4096"},
						{"provider-model-cost-in", "1.25"}, {"provider-model-cost-out", "2.5"},
						{"provider-model-cost-read", "0.125"}, {"provider-model-cost-write", "0.25"},
					}
					ids := make(map[string]uint64)
					for i, field := range fields {
						if i == 4 {
							reveal("id:provider-model-advanced")
							screen.Press("id:provider-model-advanced")
						}
						selector := "id:" + field.id
						reveal(selector)
						screen.Clear(selector)
						screen.Type(selector, field.value)
						ids[field.id] = uint64(screen.Find(selector).ID)
					}
					before, err := os.ReadFile(path)
					if err != nil || !bytes.Equal(before, original) {
						t.Fatalf("editing changed the models file before saving: err=%v", err)
					}
					if err := os.Remove(path); err != nil {
						t.Fatal(err)
					}
					if err := os.Mkdir(path, 0o700); err != nil {
						t.Fatal(err)
					}
					if embedded {
						reveal("id:provider-model-save")
					}
					screen.Press("id:provider-model-save")
					screen.WaitFor("id:provider-error", 5*time.Second)
					var problem string
					onNativeUI(t, screen, a, func() {
						h := a.providerManagerState()
						problem = h.problem.GetUntracked()
						if h.busy.GetUntracked() || !h.modelForm.GetUntracked() || !h.modelDirty.GetUntracked() || h.embedded.GetUntracked() != embedded {
							t.Error("the failed model save cleared its draft or changed the editor surface")
						}
					})
					if !strings.Contains(problem, "models.json") {
						t.Errorf("the failed model save did not report the filesystem error: %q", problem)
					}
					for _, field := range fields {
						inputs := screen.QueryMounted("id:" + field.id)
						if len(inputs) != 1 || uint64(inputs[0].ID) != ids[field.id] || inputs[0].Text != field.value {
							t.Errorf("the failed save replaced or cleared an edited model field: id=%s", field.id)
						}
					}
					form := screen.QueryMounted("id:provider-scroll")
					if len(form) != 1 || form[0].Bounds().Size.Height < viewkit.PanelControlSize*core.Points(scale) {
						t.Error("the failed model save consumed its editable viewport")
					}
					panel := "id:provider-dialog"
					if embedded {
						panel = "id:settings-content"
					}
					for _, id := range []string{"provider-model-cancel", "provider-cancel", "provider-model-save"} {
						if embedded {
							reveal("id:" + id)
						}
						settingsShellLabelFits(t, screen.Find("id:"+id), screen.Find(panel).Bounds())
					}
					if embedded {
						reveal("id:provider-error-scroll")
					}
					errorView := screen.Find("id:provider-error")
					viewport := screen.Find("id:provider-error-scroll").Bounds()
					if errorView.Text != problem || errorView.MaxLines != 0 || viewport.Size.Height < viewkit.PanelLineHeight*core.Points(scale) {
						t.Errorf("the model save error has no complete readable line: textMatches=%t maxLines=%d viewport=%v", errorView.Text == problem, errorView.MaxLines, viewport)
					}
					if viewport.Origin.Y < screen.Find(panel).Bounds().Origin.Y-1 || viewport.Origin.Y+viewport.Size.Height > screen.Find(panel).Bounds().Origin.Y+screen.Find(panel).Bounds().Size.Height+1 {
						t.Error("the model save error viewport escapes its editor")
					}
					if errorView.Bounds().Size.Height > viewport.Size.Height+1 {
						screen.Scroll("id:provider-error-scroll", errorView.Bounds().Size.Height)
						last := screen.Find("id:provider-error").Bounds()
						if last.Origin.Y+last.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
							t.Error("the final model save error line cannot be revealed")
						}
					}
					if t.Failed() {
						return
					}
					if (scale == 2 && !embedded && height == 640) || (scale == 1 && embedded && height == 640) {
						shot(screen, fmt.Sprintf("ui-audit/provider-model-save-failure-font%g-embedded-%t-height%g", scale, embedded, height))
					}
					reveal("id:provider-model-name")
					screen.Focus("id:provider-model-name")
					screen.Key("mod+end")
					const suffix = " après correction"
					screen.Type("id:provider-model-name", suffix)
					if input := screen.Find("id:provider-model-name"); uint64(input.ID) != ids["provider-model-name"] || !input.Focused || input.Text != fields[1].value+suffix {
						t.Error("the failed model save did not retain continued editing")
					}
					if err := os.Remove(path); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(path, original, 0o600); err != nil {
						t.Fatal(err)
					}
					if embedded {
						reveal("id:provider-model-save")
					}
					screen.Press("id:provider-model-save")
					screen.WaitUntil(5*time.Second, func() bool {
						saved := false
						onNativeUI(t, screen, a, func() {
							h := a.providerManagerState()
							saved = !h.busy.GetUntracked() && !h.modelForm.GetUntracked() && !h.modelDirty.GetUntracked() && h.problem.GetUntracked() == ""
						})
						return saved
					})
					cfg, _, _, err := readProviderConnection(providerID)
					if err != nil || len(cfg.Models) != 2 {
						t.Fatalf("retrying the model save changed the model set: count=%d err=%v", len(cfg.Models), err)
					}
					got := cfg.Models[0]
					other := cfg.Models[1]
					if got.ID != modelID || got.Name != fields[1].value+suffix || got.ContextWindow != 65536 || got.MaxTokens != 4096 || got.Cost != (modelCost{Input: 1.25, Output: 2.5, CacheRead: 0.125, CacheWrite: 0.25}) || other.ID != otherModel.ID || other.Name != otherModel.Name || other.ContextWindow != otherModel.ContextWindow || other.MaxTokens != otherModel.MaxTokens {
						t.Errorf("the model save retry lost its corrected draft or another model: got=%+v", cfg.Models)
					}
					if len(screen.QueryMounted("id:provider-model-name")) != 0 || len(screen.Query("id:provider-error")) != 0 {
						t.Error("successful retry did not return to the model list without its old error")
					}
				})
			}
		}
	}
}
