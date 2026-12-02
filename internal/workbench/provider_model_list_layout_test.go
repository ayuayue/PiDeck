//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestProviderModelListKeepsScaledSearchAndSelectionReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	type layoutCase struct {
		scale    float32
		embedded bool
		height   core.Points
	}
	cases := []layoutCase{{1, false, 640}, {1, true, 640}, {2, false, 640}, {2, true, 640}, {2, true, 520}}
	for _, test := range cases {
		t.Run(fmt.Sprintf("font%g/embedded=%t/height%g", test.scale, test.embedded, test.height), func(t *testing.T) {
			a, screen := welcomeLayoutFixture(t, test.scale, false, false)
			screen.Resize(960, test.height)
			const providerID = "model-list-layout"
			models := make([]modelConfig, 40)
			for i := range models {
				models[i] = modelConfig{ID: fmt.Sprintf("list-model-%02d", i), Name: fmt.Sprintf("Modèle %02d avec %s", i, strings.Repeat("un nom très long ", 3)), ContextWindow: 128000, Reasoning: true, Images: true}
			}
			if err := writeProviderConfig(providerConfig{ID: providerID, API: "openai-completions", BaseURL: "https://models.example.invalid/v1", Models: models}, true); err != nil {
				t.Fatal(err)
			}
			original, err := os.ReadFile(modelsJSONPath())
			if err != nil {
				t.Fatal(err)
			}
			onNativeUI(t, screen, a, func() {
				if test.embedded {
					a.openSettingsPane()
					a.openSettingsSection("models")
					a.providers.Set([]providerInfo{{ID: providerID, API: "openai-completions", Configured: true, Models: models}})
					a.openProviderWorkspace(providerID, "models")
				} else {
					a.openProviderDialog(providerID)
					a.selectProviderTab("models")
				}
			})
			screen.WaitUntil(5*time.Second, func() bool {
				ready := false
				onNativeUI(t, screen, a, func() {
					ready = !a.providerManagerState().loading.GetUntracked() && len(a.providerModels) == len(models)
				})
				return ready
			})
			viewports := screen.QueryMounted("id:provider-scroll")
			if len(viewports) != 1 || viewports[0].Bounds().Size.Height < viewkit.PanelControlSize*core.Points(test.scale) {
				if len(viewports) == 1 {
					t.Fatalf("model list has no readable viewport: bounds=%v scale=%g", viewports[0].Bounds(), test.scale)
				}
				t.Fatalf("model list viewport count = %d; want 1", len(viewports))
			}
			reveal := func(selector string) {
				if !test.embedded {
					screen.ScrollIntoView(selector)
					return
				}
				revealEmbeddedProviderControl(t, screen, selector)
				page, target := screen.Find("id:settings-content").Bounds(), screen.FindMounted(selector).Bounds()
				if target.Origin.Y < page.Origin.Y {
					screen.Scroll("id:settings-content", target.Origin.Y-page.Origin.Y-1)
				} else if bottom := target.Origin.Y + target.Size.Height; bottom > page.Origin.Y+page.Size.Height {
					screen.Scroll("id:settings-content", bottom-page.Origin.Y-page.Size.Height+1)
				}
			}
			panel := "id:provider-dialog"
			if test.embedded {
				panel = "id:settings-content"
			}
			for _, selector := range []string{"id:provider-fetch-models-" + providerID, "id:provider-model-add-manual-" + providerID, "id:provider-model-sort-" + providerID, "id:provider-model-filter", "id:provider-model-select-visible", "id:provider-model-clear-selection", "id:provider-model-delete-selected"} {
				reveal(selector)
				control := screen.Find(selector)
				settingsShellLabelFits(t, control, screen.Find(panel).Bounds())
				if selector == "id:provider-model-filter" && control.Input.Content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(test.scale) {
					t.Errorf("model search clips its scaled input line: content=%v scale=%g", control.Input.Content, test.scale)
				}
			}
			reveal("id:provider-model-list-model-00")
			name := screen.Find("id:provider-model-list-model-00")
			if name.Bounds().Size.Width+1 < viewkit.PanelControlSize*core.Points(test.scale) {
				t.Errorf("model actions consumed the model name: name=%v scale=%g", name.Bounds(), test.scale)
			}
			settingsShellLabelFits(t, name, screen.Find(panel).Bounds())
			for _, action := range []string{"advanced", "test", "favorite", "default", "more"} {
				selector := "id:provider-model-" + action + "-list-model-00"
				reveal(selector)
				settingsShellLabelFits(t, screen.Find(selector), screen.Find(panel).Bounds())
			}
			reveal("id:provider-model-more-list-model-00")
			screen.Press("id:provider-model-more-list-model-00")
			for _, action := range []string{"hidden", "reset", "remove"} {
				selector := "id:provider-model-" + action + "-list-model-00"
				reveal(selector)
				settingsShellLabelFits(t, screen.Find(selector), screen.Find(panel).Bounds())
			}
			reveal("id:provider-model-more-list-model-00")
			screen.Press("id:provider-model-more-list-model-00")
			if t.Failed() {
				return
			}
			if len(screen.QueryMounted("id:provider-model-row-list-model-29")) != 1 || len(screen.QueryMounted("id:provider-model-row-list-model-30")) != 0 {
				t.Fatal("model list lost its initial 30-row rendering budget")
			}
			reveal("id:provider-model-filter")
			filterID := screen.Find("id:provider-model-filter").ID
			screen.Type("id:provider-model-filter", " list-model-39 ")
			if count := screen.FindMounted("id:provider-model-count").Text; count != apptext.T("%d 个模型", 1) {
				t.Fatalf("search result count = %q; want one model", count)
			}
			reveal("id:provider-model-select-visible")
			screen.Press("id:provider-model-select-visible")
			onNativeUI(t, screen, a, func() {
				selected := a.providerManagerState().selectedModels.GetUntracked()
				if len(selected) != 1 || !selected["list-model-39"] {
					t.Errorf("selecting search results picked the wrong models: %v", selected)
				}
			})
			reveal("id:provider-model-filter")
			screen.Clear("id:provider-model-filter")
			if filter := screen.Find("id:provider-model-filter"); filter.ID != filterID || !filter.Focused {
				t.Error("selecting results or clearing search replaced the active input")
			}
			if len(screen.QueryMounted("id:provider-model-row-list-model-29")) != 1 || len(screen.QueryMounted("id:provider-model-row-list-model-30")) != 0 {
				t.Fatal("clearing search did not restore the 30-row budget")
			}
			reveal("id:provider-model-load-more")
			settingsShellLabelFits(t, screen.Find("id:provider-model-load-more"), screen.Find(panel).Bounds())
			screen.Press("id:provider-model-load-more")
			if len(screen.QueryMounted("id:provider-model-row-list-model-39")) != 1 {
				t.Fatal("loading more did not mount the remaining models")
			}
			reveal("id:provider-model-select-list-model-39")
			screen.Press("id:provider-model-select-list-model-39")
			onNativeUI(t, screen, a, func() {
				if a.providerManagerState().selectedModels.GetUntracked()["list-model-39"] {
					t.Error("clearing search discarded the previous selection before the checkbox was toggled")
				}
			})
			screen.Press("id:provider-model-select-list-model-39")
			reveal("id:provider-model-delete-selected")
			screen.Press("id:provider-model-delete-selected")
			screen.WaitFor("id:confirm-cancel", 5*time.Second)
			confirmation := screen.Find("id:confirm-ok")
			danger := ui.Alpha(screen.Find("id:confirm-tone").Style.Background, 1)
			if confirmation.Hovered {
				danger = ui.Mix(danger, ui.Black(1), 0.12)
			}
			if color := confirmation.Style.Background; color != danger {
				t.Errorf("model deletion lost its warning's color: got %#x, want %#x", color, danger)
			}
			for _, selector := range []string{"id:confirm-cancel", "id:confirm-ok"} {
				settingsShellLabelFits(t, screen.Find(selector), screen.Find("id:confirm").Bounds())
			}
			body := screen.Find("id:confirm-body-scroll")
			if body.Bounds().Size.Height < viewkit.PanelLineHeight*core.Points(test.scale) || screen.FindMounted("id:confirm-body").MaxLines != 0 {
				t.Error("model deletion confirmation lost its readable, complete description")
			}
			if remaining := body.Content.Height - body.Bounds().Size.Height - body.Offset.Y; remaining > 1 {
				screen.Scroll("id:confirm-body-scroll", remaining)
			}
			bodyEnd := screen.FindMounted("id:confirm-body").Bounds()
			viewport := screen.Find("id:confirm-body-scroll").Bounds()
			if bodyEnd.Origin.Y+bodyEnd.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
				t.Error("the end of the model deletion description cannot be read")
			}
			if (test.scale == 2 && test.embedded && test.height == 640) || (test.scale == 1 && !test.embedded) {
				shot(screen, fmt.Sprintf("ui-audit/provider-model-confirm-font%g-embedded-%t-height%g", test.scale, test.embedded, test.height))
			}
			screen.Press("id:confirm-cancel")
			reveal("id:provider-model-clear-selection")
			screen.Focus("id:provider-model-clear-selection")
			screen.Key("return")
			onNativeUI(t, screen, a, func() {
				if len(a.providerManagerState().selectedModels.GetUntracked()) != 0 {
					t.Error("clearing model selection left selected models")
				}
			})
			if current, err := os.ReadFile(modelsJSONPath()); err != nil || !bytes.Equal(current, original) {
				t.Errorf("searching, selecting or cancelling deletion changed saved models: err=%v", err)
			}
			if (test.scale == 2 && test.embedded && test.height == 640) || (test.scale == 1 && !test.embedded) {
				reveal("id:provider-model-filter")
				shot(screen, fmt.Sprintf("ui-audit/provider-model-list-font%g-embedded-%t-height%g", test.scale, test.embedded, test.height))
			}
		})
	}
}
