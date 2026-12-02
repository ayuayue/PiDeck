//go:build !js && !android && !ios

package workbench

import (
	"os"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestToolModelSettingsSelectionPersists(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	t.Cleanup(configWrites.Wait)
	onNativeUI(t, screen, a, func() {
		a.openSettingsPane()
		a.openSettingsSection("models")
	})
	screen.Press("id:models-tab-tools")
	screen.WaitFor("id:tool-commit-provider", 5*time.Second)
	screen.Press("id:tool-commit-provider")
	screen.Press("id:tool-commit-provider-0")
	screen.Press("id:tool-commit-model")
	screen.Press("id:tool-commit-model-0")
	if got := a.cfg.ToolModels["commit"]; got.Provider != "fixture" || got.Model != "fixture-chat" {
		t.Fatalf("selected tool = %+v", got)
	}
	screen.Press("id:models-tab-providers")
	screen.Press("id:models-tab-tools")
	if !screen.Exists("id:tool-commit-model >> text:Fixture") {
		t.Fatalf("selected model is blank after reopening settings\n%s", screen.Dump())
	}
}

func toolModelUIFixture(t *testing.T) (*app, *nsgotest.App) {
	t.Helper()
	st, err := newStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, st: st, cfg: st.config(), toaster: ui.NewToaster(cx),
			toolRev: core.NewSignal(cx, 0), settingsRev: core.NewSignal(cx, 0),
			providers: core.NewSignalFunc(cx, []providerInfo{{ID: "routing", Models: []modelConfig{
				{ID: "routing/fast", Name: "Fast"}, {ID: "routing/smart", Name: "Smart"},
			}}}, nil),
		}
		return core.Dynamic(func(cx *core.Scope) core.Node {
			a.settingsTick()
			return core.View{Style: ui.FillRest.Merge(core.Style{Padding: core.All(16)}), Children: []core.Node{a.toolModelsGroup(), ui.Toasts{Toaster: a.toaster}}}
		})
	}, nsgotest.Size(760, 640), nsgotest.Idiom(core.IdiomDesktop))
	t.Cleanup(configWrites.Wait)
	return a, screen
}

func TestToolModelSelectionPersists(t *testing.T) {
	a, screen := toolModelUIFixture(t)
	for _, tool := range toolNames {
		screen.Press("id:tool-" + tool + "-provider")
		screen.Press("id:tool-" + tool + "-provider-0")
		screen.Press("id:tool-" + tool + "-model")
		screen.Press("id:tool-" + tool + "-model-1")
		want := toolModelCfg{Provider: "routing", Model: "routing/smart"}
		if got := a.cfg.ToolModels[tool]; got != want {
			t.Fatalf("%s selection = %+v, want %+v", tool, got, want)
		}
		if !screen.Exists("id:tool-" + tool + "-model >> text:Smart") {
			t.Fatalf("%s selected model is blank\n%s", tool, screen.Dump())
		}
	}
	screen.Press("id:tool-commit-clear")
	if a.cfg.ToolModels["commit"].Provider != "" || a.cfg.ToolModels["prompt"].Model != "routing/smart" {
		t.Fatal("disabling one tool changed another tool's model")
	}
	configWrites.Wait()
	reopened, err := newStore(a.st.dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range toolNames {
		if got := reopened.config().ToolModels[tool]; got != a.cfg.ToolModels[tool] {
			t.Fatalf("saved %s = %+v, displayed %+v", tool, got, a.cfg.ToolModels[tool])
		}
	}
}

func TestToolModelCatalogRefreshKeepsSelection(t *testing.T) {
	a, screen := toolModelUIFixture(t)
	providers := a.providers.GetUntracked()
	onNativeUI(t, screen, a, func() {
		for _, tool := range toolNames {
			a.setToolModel(tool, "routing", "routing/smart")
		}
		a.providers.Set(nil)
	})
	for _, tool := range toolNames {
		if !screen.Exists("id:tool-"+tool+"-provider >> text:routing") || !screen.Exists("id:tool-"+tool+"-model >> text:routing/smart") {
			t.Fatalf("%s became blank when its catalog was unavailable\n%s", tool, screen.Dump())
		}
	}
	onNativeUI(t, screen, a, func() { a.providers.Set(providers) })
	for _, tool := range toolNames {
		if !screen.Exists("id:tool-" + tool + "-model >> text:Smart") {
			t.Fatalf("%s did not recover its model label", tool)
		}
		if got := a.cfg.ToolModels[tool]; got != (toolModelCfg{Provider: "routing", Model: "routing/smart"}) {
			t.Fatalf("refresh changed %s to %+v", tool, got)
		}
	}
}

func TestToolModelSearchSurvivesCatalogRefresh(t *testing.T) {
	a, screen := toolModelUIFixture(t)
	onNativeUI(t, screen, a, func() { a.setToolModel("commit", "routing", "routing/fast") })
	screen.Press("id:tool-commit-model")
	screen.Type("id:tool-commit-model-search", "routing/smart")
	searchID := screen.Find("id:tool-commit-model-search").ID
	onNativeUI(t, screen, a, func() {
		a.providers.Set([]providerInfo{{ID: "routing", Models: []modelConfig{
			{ID: "routing/smart", Name: "Smart"}, {ID: "routing/fast", Name: "Fast"},
		}}})
	})
	search := screen.Find("id:tool-commit-model-search")
	if search.ID != searchID || search.Text != "routing/smart" {
		t.Fatal("catalog refresh replaced or cleared the model search")
	}
	screen.Press("id:tool-commit-model-0")
	if got := a.cfg.ToolModels["commit"].Model; got != "routing/smart" {
		t.Fatalf("selected reordered model = %q", got)
	}
}

func TestToolModelDropdownLongLabelsFit(t *testing.T) {
	a, screen := toolModelUIFixture(t)
	name := strings.Repeat("DeepSeek routing group ", 5)
	id := "routing/" + strings.Repeat("long-model-id-", 15)
	onNativeUI(t, screen, a, func() {
		a.providers.Set([]providerInfo{{ID: "routing", Models: []modelConfig{{ID: id, Name: name}}}})
		a.setToolModel("commit", "routing", id)
	})
	screen.Press("id:tool-commit-model")
	row := screen.Find("id:tool-commit-model-0").Bounds()
	field := screen.Find("id:tool-commit-model").Bounds()
	if row.Origin.X < 0 || row.Origin.X+row.Size.Width > 760 || row.Size.Width > field.Size.Width {
		t.Fatalf("long model row overflows its field/window: row=%+v, field=%+v", row, field)
	}
	texts := screen.Query("id:tool-commit-model-0 >> role:text")
	if len(texts) != 2 || texts[1].Bounds().Origin.Y <= texts[0].Bounds().Origin.Y {
		t.Fatal("model name and ID must occupy separate lines")
	}
	screen.Type("id:tool-commit-model-search", id)
	screen.Press("id:tool-commit-model-0")
	if got := a.cfg.ToolModels["commit"].Model; got != id {
		t.Fatalf("long model ID was truncated on save: %q", got)
	}
}

func TestToolModelSaveFailureIsVisible(t *testing.T) {
	a, screen := toolModelUIFixture(t)
	// Atomic rename must fail when its destination is a directory.
	if err := os.Mkdir(a.st.path, 0o755); err != nil {
		t.Fatal(err)
	}
	screen.Press("id:tool-commit-provider")
	screen.Press("id:tool-commit-provider-0")
	screen.WaitFor("text:保存失败", 5*time.Second)
}
