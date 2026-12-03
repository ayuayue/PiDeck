//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestProviderWorkspaceFailureKeepsScaledDraftAndRetryReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, height := range []core.Points{640, 520} {
			t.Run(fmt.Sprintf("font%g/height%g", scale, height), func(t *testing.T) {
				a, screen := welcomeLayoutFixture(t, scale, false, false)
				screen.Resize(960, height)
				configDir := os.Getenv("PIDECK_V2_PI_CONFIG")
				for range 7 {
					configDir = filepath.Join(configDir, "configuration-du-fournisseur-au-chemin-long")
				}
				t.Setenv("PIDECK_V2_PI_CONFIG", configDir)
				const providerID = "workspace-failure-test"
				const key = "PROVIDER_WORKSPACE_TEST_KEY"
				if err := writeProviderConfig(providerConfig{ID: providerID, API: "openai-completions", BaseURL: "https://before.example.invalid/v1", APIKey: key}, true); err != nil {
					t.Fatal(err)
				}
				path := modelsJSONPath()
				original, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				onNativeUI(t, screen, a, func() {
					a.openSettingsPane()
					a.openSettingsSection("models")
					a.providers.Set([]providerInfo{{ID: providerID, API: "openai-completions", Configured: true}})
					a.openProviderWorkspace(providerID, "connection")
				})
				screen.WaitUntil(5*time.Second, func() bool {
					return len(screen.QueryMounted("id:provider-base")) == 1
				})
				for _, id := range []string{"provider-cancel", "provider-save"} {
					revealEmbeddedProviderControl(t, screen, "id:"+id)
					settingsShellLabelFits(t, screen.Find("id:"+id), screen.Find("id:settings-content").Bounds())
				}
				forms := screen.QueryMounted("id:provider-scroll")
				if len(forms) != 1 {
					t.Fatalf("expected one embedded editor, got %d", len(forms))
				}
				if form := forms[0].Bounds(); form.Size.Height < viewkit.PanelControlSize*core.Points(scale) {
					t.Errorf("the embedded provider has no editable viewport: form=%v scale=%g", form, scale)
				}
				if t.Failed() {
					return
				}
				revealEmbeddedProviderControl(t, screen, "id:provider-base")
				screen.Clear("id:provider-base")
				const draft = "https://draft.example.invalid/v1"
				screen.Type("id:provider-base", draft)
				inputID := screen.Find("id:provider-base").ID
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
				if err := os.Mkdir(path, 0o700); err != nil {
					t.Fatal(err)
				}
				revealEmbeddedProviderControl(t, screen, "id:provider-save")
				screen.Press("id:provider-save")
				screen.WaitFor("id:provider-error", 5*time.Second)
				var problem string
				onNativeUI(t, screen, a, func() {
					h := a.providerManagerState()
					problem = h.problem.GetUntracked()
					if h.busy.GetUntracked() || !h.dirty.GetUntracked() || !h.embedded.GetUntracked() || a.providerBase.GetUntracked() != draft || a.providerKeySig.GetUntracked() != key {
						t.Error("a failed embedded save cleared its draft or changed its editor surface")
					}
				})
				if !strings.Contains(problem, "models.json") {
					t.Errorf("the embedded save did not report its filesystem failure: %q", problem)
				}
				if inputs := screen.QueryMounted("id:provider-base"); len(inputs) != 1 || inputs[0].ID != inputID {
					t.Error("the embedded save error replaced its editable input")
				}
				for _, id := range []string{"provider-cancel", "provider-save"} {
					revealEmbeddedProviderControl(t, screen, "id:"+id)
					settingsShellLabelFits(t, screen.Find("id:"+id), screen.Find("id:settings-content").Bounds())
				}
				form := screen.QueryMounted("id:provider-scroll")[0].Bounds()
				if form.Size.Height < viewkit.PanelControlSize*core.Points(scale) {
					t.Errorf("the embedded save error consumed its editable viewport: form=%v scale=%g", form, scale)
				}
				if t.Failed() {
					return
				}
				revealEmbeddedProviderControl(t, screen, "id:provider-error-scroll")
				errorView := screen.Find("id:provider-error")
				if errorView.Text != problem || errorView.MaxLines != 0 {
					t.Error("the embedded error must remain readable in full")
				}
				viewport := screen.Find("id:provider-error-scroll").Bounds()
				panel := screen.Find("id:settings-content").Bounds()
				if viewport.Size.Height <= 0 || viewport.Origin.Y < panel.Origin.Y || viewport.Origin.Y+viewport.Size.Height > panel.Origin.Y+panel.Size.Height {
					t.Errorf("the embedded error viewport escapes settings: viewport=%v panel=%v", viewport, panel)
				}
				if errorView.Bounds().Size.Height > viewport.Size.Height+1 {
					before := errorView.Bounds().Origin.Y
					screen.Scroll("id:provider-error-scroll", errorView.Bounds().Size.Height)
					after := screen.Find("id:provider-error").Bounds()
					if after.Origin.Y >= before || after.Origin.Y+after.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
						t.Errorf("the final embedded error line cannot be revealed: before=%g after=%v viewport=%v", before, after, viewport)
					}
				}
				revealEmbeddedProviderControl(t, screen, "id:provider-base")
				screen.Focus("id:provider-base")
				screen.Key("mod+end")
				const suffix = "/recovered"
				screen.Type("id:provider-base", suffix)
				if input := screen.Find("id:provider-base"); input.ID != inputID || input.Text != draft+suffix {
					t.Error("the embedded failed save did not preserve continued editing")
				}
				if (scale == 2 && height == 520) || (scale == 1 && height == 640) {
					shot(screen, fmt.Sprintf("ui-audit/provider-workspace-failure-font%g-height%g", scale, height))
				}
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, original, 0o600); err != nil {
					t.Fatal(err)
				}
				revealEmbeddedProviderControl(t, screen, "id:provider-save")
				screen.Press("id:provider-save")
				screen.WaitUntil(5*time.Second, func() bool {
					var saved bool
					onNativeUI(t, screen, a, func() {
						h := a.providerManagerState()
						saved = !h.busy.GetUntracked() && !h.dirty.GetUntracked() && h.problem.GetUntracked() == "" && h.embedded.GetUntracked()
					})
					return saved
				})
				cfg, _, _, err := readProviderConnection(providerID)
				if err != nil || cfg.BaseURL != draft+suffix || cfg.APIKey != key {
					t.Errorf("retrying the embedded save did not persist its corrected draft: err=%v", err)
				}
				if views := screen.QueryMounted("id:provider-base"); len(views) != 1 || views[0].ID != inputID {
					t.Error("retrying the embedded save replaced its editable input")
				}
				if len(screen.Query("id:provider-error")) != 0 {
					t.Error("a successful embedded retry retained its previous error")
				}
				revealEmbeddedProviderControl(t, screen, "id:provider-cancel")
				screen.Press("id:provider-cancel")
				screen.WaitForGone("id:provider-dialog", 5*time.Second)
				if len(screen.QueryMounted("id:provider-workspace-empty")) != 1 {
					t.Error("closing the saved editor did not restore the provider workspace")
				}
			})
		}
	}
}

func revealEmbeddedProviderControl(t *testing.T, screen *nsgotest.App, selector string) {
	t.Helper()
	screen.ScrollIntoView(selector)
	if nsgotest.Target() != "windows" {
		return
	}
	page := screen.Find("id:settings-content")
	viewport, target := page.Bounds(), screen.FindMounted(selector).Bounds()
	var delta core.Points
	if target.Origin.Y < viewport.Origin.Y {
		delta = target.Origin.Y - viewport.Origin.Y - 1
	} else if target.Origin.Y+target.Size.Height > viewport.Origin.Y+viewport.Size.Height {
		delta = target.Origin.Y + target.Size.Height - viewport.Origin.Y - viewport.Size.Height + 1
	}
	if delta == 0 || page.Content.Height <= viewport.Size.Height {
		return
	}
	// A native wheel gesture over the page's middle can hit the nested error
	// scroller. Drag the outer thumb instead, using the platform's thumb geometry.
	span := page.Content.Height - viewport.Size.Height
	thumb := max(core.Points(24), viewport.Size.Height*viewport.Size.Height/page.Content.Height)
	track := viewport.Size.Height - thumb
	start := page.Offset.Y/span*track + thumb/2
	to := min(max(page.Offset.Y+delta, 0), span)
	screen.DragAt("id:settings-content", core.Point{X: viewport.Size.Width - 6, Y: start}, core.Point{Y: (to - page.Offset.Y) / span * track})
}
