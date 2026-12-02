//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

func TestProviderModelRowsKeepSettingsVisibleAndCompact(t *testing.T) {
	for _, width := range []core.Points{1520, 900} {
		t.Run(fmt.Sprintf("width-%.0f", width), func(t *testing.T) {
			a, screen := startNativeSettingsApp(t)
			cfg := readProviderConfigs()[0]
			cfg.Models = []modelConfig{
				{ID: "long-reasoning-model-with-a-detailed-version-id", Name: "A deliberately long model name with reasoning and image support", Reasoning: true, Images: true, ContextWindow: 128000},
				{ID: "second-model", Name: "Second model"},
			}
			for i := 2; i < 14; i++ {
				cfg.Models = append(cfg.Models, modelConfig{ID: fmt.Sprintf("chat-%02d", i), Name: fmt.Sprintf("Chat model %02d", i), ContextWindow: 128000})
			}
			if err := saveProviderModels(cfg.ID, cfg.Models); err != nil {
				t.Fatal(err)
			}
			screen.Resize(width, 800)
			onNativeUI(t, screen, a, func() {
				a.openSettingsPane()
				a.openSettingsSection("models")
				a.refreshProviders()
			})
			screen.WaitUntil(5*time.Second, func() bool {
				for _, provider := range a.providers.GetUntracked() {
					if provider.ID == cfg.ID {
						return len(provider.Models) == len(cfg.Models)
					}
				}
				return false
			})
			onNativeUI(t, screen, a, func() { a.openProviderWorkspace("fixture", "models") })
			const token = "long-reasoning-model-with-a-detailed-version-id"
			screen.WaitFor("id:provider-model-"+token, 5*time.Second)
			row := screen.Find("id:provider-model-row-" + token).WindowFrame()
			if row.Size.Height > viewkit.PanelControlSize+viewkit.PanelInset {
				t.Errorf("model row height = %.1f; want at most %.1f", row.Size.Height, viewkit.PanelControlSize+viewkit.PanelInset)
			}
			screen.WaitFor("id:provider-model-advanced-"+token, 5*time.Second)
			viewport := screen.Find("id:provider-scroll").WindowFrame()
			name := screen.Find("id:provider-model-" + token).WindowFrame()
			for _, action := range []string{"advanced", "test", "favorite", "default", "more"} {
				frame := screen.Find("id:provider-model-" + action + "-" + token).WindowFrame()
				if frame.Origin.X < name.Origin.X+name.Size.Width-1 || frame.Origin.Y < row.Origin.Y || frame.Origin.Y+frame.Size.Height > row.Origin.Y+row.Size.Height {
					t.Errorf("%s is outside the action column: frame=%+v name=%+v row=%+v", action, frame, name, row)
				}
				if right := frame.Origin.X + frame.Size.Width; right > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
					t.Errorf("%s overlaps the scroll gutter: right=%.1f viewport=%+v", action, right, viewport)
				}
			}
			shot(screen, fmt.Sprintf("providers/model-rows-%.0f", width))
			screen.Press("id:provider-model-advanced-" + token)
			screen.WaitFor("id:provider-model-user-agent", 5*time.Second)
			onNativeUI(t, screen, a, func() {
				if got := a.providerManager.modelAdvanced.id; got != token {
					t.Errorf("advanced settings opened %q; want %q", got, token)
				}
			})
			screen.Press("id:provider-model-advanced-cancel")
			screen.WaitFor("id:provider-model-"+token, 5*time.Second)
			screen.Press("id:provider-model-" + token)
			screen.WaitFor("id:provider-model-id", 5*time.Second)
		})
	}
}

func TestProviderModelSearchCountAndSelectionAgree(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, a, func() {
		a.openSettingsPane()
		a.openSettingsSection("models")
		a.openProviderWorkspace("fixture", "models")
	})
	const filter = "id:provider-model-filter"
	screen.WaitFor(filter, 5*time.Second)
	if !screen.Find("id:provider-model-clear-selection").Props.Disabled {
		t.Fatal("clear selection is enabled with nothing selected")
	}
	screen.Type(filter, " fixture-chat ")
	if got := screen.Find("id:provider-model-count").Text; got != "1 个模型" {
		t.Fatalf("matching model count = %q; want one model", got)
	}
	screen.Press("id:provider-model-select-visible")
	onNativeUI(t, screen, a, func() {
		if selected := a.providerManager.selectedModels.GetUntracked(); len(selected) != 1 || !selected["fixture-chat"] {
			t.Errorf("select search results disagrees with the visible list: %v", selected)
		}
	})
	screen.Clear(filter)
	screen.Type(filter, "no-matching-model")
	if got := screen.Find("id:provider-model-count").Text; got != "0 个模型" {
		t.Errorf("empty result count = %q; want zero models", got)
	}
	if !screen.Find("id:provider-model-select-visible").Props.Disabled {
		t.Error("select search results is enabled with no matches")
	}
	screen.Press("id:provider-model-clear-selection")
	onNativeUI(t, screen, a, func() {
		if got := a.providerManager.selectedModels.GetUntracked(); len(got) != 0 {
			t.Errorf("clearing a filtered selection left models selected: %v", got)
		}
	})
}
