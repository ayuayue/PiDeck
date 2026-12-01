//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"math"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
)

func TestProviderModelEditorsRestoreListContext(t *testing.T) {
	for _, editor := range []string{"basic", "advanced"} {
		for _, save := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/save-%t", editor, save), func(t *testing.T) {
				a, screen := startNativeSettingsApp(t)
				cfg := providerConfig{ID: "scroll-models", API: "openai-completions", BaseURL: "https://example.invalid/v1"}
				for i := 0; i < 65; i++ {
					cfg.Models = append(cfg.Models, modelConfig{ID: fmt.Sprintf("keep-%02d", i), Name: fmt.Sprintf("Keep model %02d", i)})
				}
				cfg.Models = append(cfg.Models, modelConfig{ID: "other", Name: "Other model"})
				if err := writeProviderConfig(cfg, true); err != nil {
					t.Fatal(err)
				}
				screen.Resize(900, 640)
				onNativeUI(t, screen, a, func() {
					a.openSettingsPane()
					a.openSettingsSection("models")
					a.openProviderWorkspace(cfg.ID, "models")
				})
				screen.WaitFor("id:provider-model-filter", 5*time.Second)
				screen.Type("id:provider-model-filter", "keep")
				screen.Press("id:provider-model-select-keep-00")
				screen.Scroll("id:provider-scroll", 10000)
				screen.Press("id:provider-model-load-more")
				screen.Scroll("id:provider-scroll", 650)
				viewport := screen.Find("id:provider-scroll").WindowFrame()
				var target string
				for i := 30; i < 60; i++ {
					id := fmt.Sprintf("keep-%02d", i)
					frame := screen.Find("id:provider-model-row-" + id).WindowFrame()
					if frame.Origin.Y >= viewport.Origin.Y+viewkit.PanelInset && frame.Origin.Y+frame.Size.Height <= viewport.Origin.Y+viewport.Size.Height-viewkit.PanelInset {
						target = id
						break
					}
				}
				if target == "" {
					t.Fatal("no model from the second page is fully visible after scrolling")
				}
				row := "id:provider-model-row-" + target
				before := screen.Find(row).WindowFrame()
				open, field, cancel, submit := "id:provider-model-"+target, "id:provider-model-name", "id:provider-model-cancel", "id:provider-model-save"
				if editor == "advanced" {
					open, field = "id:provider-model-advanced-"+target, "id:provider-model-user-agent"
					cancel, submit = "id:provider-model-advanced-cancel", "id:provider-model-advanced-save"
				}
				screen.Press(open)
				screen.WaitFor(field, 5*time.Second)
				firstField := "id:provider-model-id"
				if editor == "advanced" {
					firstField = field
				}
				formViewport := screen.Find("id:provider-scroll").WindowFrame()
				first := screen.Find(firstField).WindowFrame()
				if first.Origin.Y < formViewport.Origin.Y || first.Origin.Y+first.Size.Height > formViewport.Origin.Y+formViewport.Size.Height {
					t.Errorf("%s editor did not open at its first field: field=%+v viewport=%+v", editor, first, formViewport)
				}
				screen.Type(field, " edited")
				if save {
					screen.Press(submit)
				} else {
					screen.Press(cancel)
					screen.WaitFor("id:confirm-ok", 5*time.Second)
					screen.Press("id:confirm-cancel")
					screen.WaitFor(field, 5*time.Second)
					screen.Press(cancel)
					screen.WaitFor("id:confirm-ok", 5*time.Second)
					screen.Press("id:confirm-ok")
				}
				screen.WaitFor(row, 5*time.Second)
				after := screen.Find(row).WindowFrame()
				if math.Abs(float64(after.Origin.Y-before.Origin.Y)) > 1 {
					t.Errorf("returning from %s moved %s: before=%+v after=%+v", editor, target, before, after)
				}
				onNativeUI(t, screen, a, func() {
					h := a.providerManager
					if query, limit := h.modelQuery.GetUntracked(), h.modelLimit.GetUntracked(); query != "keep" || limit != 60 {
						t.Errorf("returning replaced the list filter/page: query=%q limit=%d", query, limit)
					}
					if !h.selectedModels.GetUntracked()["keep-00"] {
						t.Error("returning cleared the model selection")
					}
				})
				if len(screen.Query("id:provider-model-row-keep-59")) != 1 || len(screen.Query("id:provider-model-row-keep-64")) != 0 || len(screen.Query("id:provider-model-row-other")) != 0 {
					t.Error("returning did not preserve the filtered, windowed model list")
				}
				shot(screen, fmt.Sprintf("providers/model-return-%s-%t", editor, save))
			})
		}
	}
}

func TestProviderModelListStartsAtTopForAnotherProvider(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	var models []modelConfig
	for i := 0; i < 35; i++ {
		models = append(models, modelConfig{ID: fmt.Sprintf("model-%02d", i)})
	}
	if err := saveProviderModels("fixture", models); err != nil {
		t.Fatal(err)
	}
	if err := writeProviderConfig(providerConfig{ID: "second", API: "openai-completions", BaseURL: "https://example.invalid/v1", Models: models}, true); err != nil {
		t.Fatal(err)
	}
	screen.Resize(900, 640)
	onNativeUI(t, screen, a, func() {
		a.openSettingsPane()
		a.openSettingsSection("models")
		a.openProviderWorkspace("fixture", "models")
	})
	screen.WaitFor("id:provider-model-filter", 5*time.Second)
	screen.Type("id:provider-model-filter", "model")
	screen.Press("id:provider-model-select-model-00")
	screen.Scroll("id:provider-scroll", 500)
	onNativeUI(t, screen, a, func() { a.openProviderWorkspace("second", "models") })
	screen.WaitFor("id:provider-model-add-manual-second", 5*time.Second)
	viewport := screen.Find("id:provider-scroll").WindowFrame()
	filter := screen.Find("id:provider-model-filter").WindowFrame()
	if filter.Origin.Y < viewport.Origin.Y || filter.Origin.Y+filter.Size.Height > viewport.Origin.Y+viewport.Size.Height {
		t.Fatalf("new provider inherited the old scroll position: filter=%+v viewport=%+v", filter, viewport)
	}
	onNativeUI(t, screen, a, func() {
		h := a.providerManager
		if query, limit, selected := h.modelQuery.GetUntracked(), h.modelLimit.GetUntracked(), h.selectedModels.GetUntracked(); query != "" || limit != 30 || len(selected) != 0 {
			t.Errorf("new provider inherited the old list context: query=%q limit=%d selected=%v", query, limit, selected)
		}
	})
}
