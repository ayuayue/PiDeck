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
)

func TestProviderSaveFailureKeepsScaledDraftAndActionsReachable(t *testing.T) {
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
				if err := writeProviderConfig(providerConfig{ID: "failure-test", API: "openai-completions", BaseURL: "https://before.example.invalid/v1", APIKey: "PROVIDER_DRAFT_TEST_KEY"}, true); err != nil {
					t.Fatal(err)
				}
				path := modelsJSONPath()
				original, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				onNativeUI(t, screen, a, func() { a.openProviderDialog("failure-test") })
				screen.WaitFor("id:provider-base", 5*time.Second)
				screen.ScrollIntoView("id:provider-base")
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
				screen.Press("id:provider-save")
				screen.WaitFor("id:provider-error", 5*time.Second)
				var problem string
				onNativeUI(t, screen, a, func() {
					h := a.providerManagerState()
					problem = h.problem.GetUntracked()
					if h.busy.GetUntracked() || !h.dirty.GetUntracked() || a.providerBase.GetUntracked() != draft || a.providerKeySig.GetUntracked() != "PROVIDER_DRAFT_TEST_KEY" {
						t.Error("a failed save cleared a draft or left the manager busy")
					}
				})
				if !strings.Contains(problem, "models.json") {
					t.Errorf("the save did not report its filesystem failure: %q", problem)
				}
				inputs := screen.QueryMounted("id:provider-base")
				if len(inputs) != 1 {
					t.Errorf("the failed save must retain one editable input: got %d", len(inputs))
				} else if inputs[0].ID != inputID {
					t.Errorf("the save error replaced the editable input: before=%v after=%v", inputID, inputs[0].ID)
				}
				panel := screen.Find("id:provider-dialog").Bounds()
				for _, id := range []string{"provider-cancel", "provider-save"} {
					settingsShellLabelFits(t, screen.Find("id:"+id), panel)
				}
				forms := screen.QueryMounted("id:provider-scroll")
				if len(forms) != 1 {
					t.Errorf("the failed save must retain one editable form: got %d", len(forms))
				} else if form := forms[0].Bounds(); form.Size.Height < viewkit.PanelControlSize*core.Points(scale) {
					t.Errorf("the save error consumed the editable form: form=%v scale=%g", form, scale)
				}
				if t.Failed() {
					return
				}
				errorView := screen.Find("id:provider-error")
				if errorView.Text != problem || errorView.MaxLines != 0 {
					t.Error("the filesystem error must remain readable in full")
				}
				viewport := screen.Find("id:provider-error-scroll").Bounds()
				if viewport.Size.Height <= 0 || viewport.Origin.Y < panel.Origin.Y || viewport.Origin.Y+viewport.Size.Height > panel.Origin.Y+panel.Size.Height {
					t.Errorf("the error viewport escapes the provider manager: viewport=%v panel=%v", viewport, panel)
				}
				if errorView.Bounds().Size.Height > viewport.Size.Height+1 {
					before := errorView.Bounds().Origin.Y
					screen.Scroll("id:provider-error-scroll", errorView.Bounds().Size.Height)
					after := screen.Find("id:provider-error").Bounds()
					if after.Origin.Y >= before || after.Origin.Y+after.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
						t.Errorf("the final error line cannot be scrolled into view: before=%g after=%v viewport=%v", before, after, viewport)
					}
				}
				if (scale == 2 && height == 520) || (scale == 1 && height == 640) {
					shot(screen, fmt.Sprintf("ui-audit/provider-save-failure-font%g-height%g", scale, height))
				}
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, original, 0o600); err != nil {
					t.Fatal(err)
				}
				screen.Press("id:provider-save")
				screen.WaitUntil(5*time.Second, func() bool {
					var saved bool
					onNativeUI(t, screen, a, func() {
						h := a.providerManagerState()
						saved = !h.busy.GetUntracked() && !h.dirty.GetUntracked() && h.problem.GetUntracked() == ""
					})
					return saved
				})
				cfg, _, _, err := readProviderConnection("failure-test")
				if err != nil || cfg.BaseURL != draft || cfg.APIKey != "PROVIDER_DRAFT_TEST_KEY" {
					t.Errorf("retrying the save did not persist the preserved draft: err=%v", err)
				}
				if views := screen.QueryMounted("id:provider-base"); len(views) != 1 || views[0].ID != inputID {
					t.Error("retrying the save replaced the editable input")
				}
				if len(screen.Query("id:provider-error")) != 0 {
					t.Error("a successful retry retained its previous error")
				}
			})
		}
	}
}
