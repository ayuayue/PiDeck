//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
)

func TestProviderModelEditorNavigationKeepsContextVisible(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	previousLanguage := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(previousLanguage) })
	model := modelConfig{ID: strings.Repeat("detailed-model-", 8) + "chat", Name: "Fixture model"}
	if err := saveProviderModels("fixture", []modelConfig{model}); err != nil {
		t.Fatal(err)
	}
	onNativeUI(t, screen, a, func() {
		a.setLanguage(apptext.LangEnUS)
		a.openSettingsPane()
		a.openSettingsSection("models")
		a.openProviderWorkspace("fixture", "models")
	})
	screen.Resize(900, 640)
	screen.WaitFor("id:provider-model-"+model.ID, 5*time.Second)
	pane := screen.Find("id:provider-dialog").WindowFrame()
	for _, id := range []string{"provider-tab-connection", "provider-tab-models", "provider-tab-usage"} {
		tab := screen.Find("id:" + id).WindowFrame()
		if tab.Origin.X < pane.Origin.X || tab.Origin.X+tab.Size.Width > pane.Origin.X+pane.Size.Width {
			t.Fatalf("%s overflows the narrow provider pane: tab=%+v pane=%+v", id, tab, pane)
		}
	}

	assertEditorHeader := func(backID string) {
		t.Helper()
		back := screen.Find("id:" + backID).WindowFrame()
		viewport := screen.Find("id:provider-scroll").WindowFrame()
		if back.Origin.Y+back.Size.Height > viewport.Origin.Y || back.Origin.X < viewport.Origin.X {
			t.Fatalf("return action must remain above the form: back=%+v viewport=%+v", back, viewport)
		}
		identity := screen.Find("id:provider-model-editor-id")
		if identity.Text != model.ID {
			t.Fatalf("editor identifies %q; want %q", identity.Text, model.ID)
		}
		frame := identity.WindowFrame()
		// Fractional native scaling rounds bounds to float32 coordinates.
		if inset := viewport.Origin.X + viewport.Size.Width - frame.Origin.X - frame.Size.Width; inset < viewkit.PanelInset-0.01 {
			t.Fatalf("long model ID overflows the editor header: identity=%+v viewport=%+v", frame, viewport)
		}
	}

	screen.Press("id:provider-model-" + model.ID)
	screen.WaitFor("id:provider-model-name", 5*time.Second)
	shot(screen, "providers/editor-navigation-basic")
	assertEditorHeader("provider-model-cancel")
	screen.Type("id:provider-model-name", " draft")
	screen.Press("id:provider-model-cancel")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-cancel")
	screen.WaitFor("id:provider-model-name", 5*time.Second)
	assertEditorHeader("provider-model-cancel")
	screen.Press("id:provider-model-cancel")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-ok")
	screen.WaitFor("id:provider-model-"+model.ID, 5*time.Second)

	screen.Press("id:provider-model-advanced-" + modelTestToken(model.ID))
	screen.WaitFor("id:provider-model-user-agent", 5*time.Second)
	assertEditorHeader("provider-model-advanced-cancel")
	screen.Type("id:provider-model-user-agent", "navigation-agent")
	// Switching this provider's sections keeps its unsaved model draft.
	screen.Press("id:provider-tab-usage")
	screen.WaitFor("id:provider-usage-preview", 5*time.Second)
	if len(screen.Query("id:provider-model-editor-id")) != 0 {
		t.Fatal("model editor context leaked into the usage section")
	}
	screen.Press("id:provider-tab-models")
	screen.WaitFor("id:provider-model-user-agent", 5*time.Second)
	assertEditorHeader("provider-model-advanced-cancel")
	screen.Press("id:provider-model-advanced-cancel")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-cancel")
	screen.WaitFor("id:provider-model-user-agent", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		if got := a.providerManager.modelAdvanced.agent.GetUntracked(); got != "navigation-agent" {
			t.Errorf("section navigation lost the advanced draft: %q", got)
		}
	})
	shot(screen, "providers/editor-navigation")
	screen.Press("id:provider-model-advanced-save")
	screen.WaitFor("id:provider-model-"+model.ID, 5*time.Second)
	if len(screen.Query("id:provider-model-editor-id")) != 0 {
		t.Fatal("saved model kept the editor header on the list")
	}
	cfg, err := readModelAdvanced("fixture", model.ID)
	if err != nil || cfg.UserAgent != "navigation-agent" {
		t.Fatalf("saving the advanced draft after section navigation: agent=%q err=%v", cfg.UserAgent, err)
	}
}
