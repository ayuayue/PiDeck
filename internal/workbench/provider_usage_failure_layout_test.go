//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"fmt"
	"os"
	"reflect"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

func TestProviderUsageSaveFailureKeepsScaledDraftAndRetryReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, embedded := range []bool{false, true} {
			for _, height := range []core.Points{640, 520} {
				t.Run(fmt.Sprintf("font%g/embedded=%t/height%g", scale, embedded, height), func(t *testing.T) {
					a, screen := welcomeLayoutFixture(t, scale, false, false)
					screen.Resize(960, height)
					const providerID, otherID = "usage-save-failure-test", "other-usage-provider"
					connection := providerConfig{ID: providerID, API: "openai-completions", BaseURL: "https://chat.example.invalid/v1", APIKey: "USAGE_RECOVERY_CHAT_KEY"}
					if err := writeProviderConfig(connection, true); err != nil {
						t.Fatal(err)
					}
					connectionBytes, err := os.ReadFile(modelsJSONPath())
					if err != nil {
						t.Fatal(err)
					}
					disabled, interval := false, 0
					original := usageProbeConfig{Enabled: &disabled, Template: "general", TimeoutSecs: 10, IntervalMinutes: &interval, BaseURL: "https://usage.example.invalid/wallet", APIKey: "USAGE_RECOVERY_KEY", ValuePath: "data.balance", CurrencyPath: "data.currency"}
					if err := saveUsageProbeConfig(providerID, original); err != nil {
						t.Fatal(err)
					}
					other := usageProbeConfig{Enabled: &disabled, Template: "general", TimeoutSecs: 15, IntervalMinutes: &interval, BaseURL: "https://other.example.invalid/wallet", APIKey: "OTHER_USAGE_RECOVERY_KEY"}
					if err := saveUsageProbeConfig(otherID, other); err != nil {
						t.Fatal(err)
					}
					doc, err := readUsageProbeDocument()
					if err != nil {
						t.Fatal(err)
					}
					doc["future"] = "root-untouched"
					doc["providers"].(map[string]any)[providerID].(map[string]any)["future"] = "provider-untouched"
					if err := writeUsageProbeDocument(doc); err != nil {
						t.Fatal(err)
					}
					path := usageProbeConfigPath()
					originalBytes, err := os.ReadFile(path)
					if err != nil {
						t.Fatal(err)
					}
					onNativeUI(t, screen, a, func() {
						if embedded {
							a.openSettingsPane()
							a.openSettingsSection("models")
							a.providers.Set([]providerInfo{{ID: providerID, API: connection.API, Configured: true}})
							a.openProviderWorkspace(providerID, "usage")
						} else {
							a.openProviderDialog(providerID)
							a.selectProviderTab("usage")
						}
					})
					screen.WaitUntil(5*time.Second, func() bool {
						ready := false
						onNativeUI(t, screen, a, func() {
							h := a.providerManagerState()
							ready = !h.loading.GetUntracked() && h.usage != nil
						})
						return ready
					})
					reveal := func(selector string) {
						if !embedded {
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
					fields := []struct{ key, value string }{
						{"baseUrl", "https://edited.example.invalid/wallet"}, {"apiKey", "USAGE_RECOVERY_EDITED_KEY"},
						{"valuePath", "data.editedBalance"}, {"currencyPath", "data.editedCurrency"},
						{"timeout", "25"}, {"interval", "0"},
					}
					ids := make(map[string]uint64)
					for _, field := range fields {
						selector := "id:provider-usage-" + field.key
						reveal(selector)
						screen.Clear(selector)
						screen.Type(selector, field.value)
						ids[field.key] = uint64(screen.Find(selector).ID)
					}
					before, err := os.ReadFile(path)
					if err != nil || !bytes.Equal(before, originalBytes) {
						t.Fatalf("editing usage settings changed the saved configuration: err=%v", err)
					}
					if err := os.Remove(path); err != nil {
						t.Fatal(err)
					}
					if err := os.Mkdir(path, 0o700); err != nil {
						t.Fatal(err)
					}
					if embedded {
						reveal("id:provider-usage-save")
					}
					screen.Press("id:provider-usage-save")
					var problem string
					screen.WaitUntil(5*time.Second, func() bool {
						failed := false
						onNativeUI(t, screen, a, func() {
							h := a.providerManagerState()
							problem = h.usage.problem.GetUntracked()
							failed = !h.busy.GetUntracked() && problem != ""
						})
						return failed
					})
					onNativeUI(t, screen, a, func() {
						h := a.providerManagerState()
						if !h.usage.dirty.GetUntracked() || h.usage.readErr != nil || h.embedded.GetUntracked() != embedded || h.tab.GetUntracked() != "usage" || !a.providerOpen.GetUntracked() {
							t.Error("the failed usage save cleared its draft or left the editor")
						}
					})
					for _, field := range fields {
						inputs := screen.QueryMounted("id:provider-usage-" + field.key)
						if len(inputs) != 1 || uint64(inputs[0].ID) != ids[field.key] || inputs[0].Text != field.value {
							t.Errorf("the failed usage save replaced or cleared a draft field: key=%s", field.key)
						}
					}
					if info, err := os.Stat(path); err != nil || !info.IsDir() {
						t.Fatalf("the failed usage save replaced the obstructing target: err=%v", err)
					}
					panel := "id:provider-dialog"
					if embedded {
						panel = "id:settings-content"
					}
					for _, id := range []string{"provider-cancel", "provider-usage-save"} {
						if embedded {
							reveal("id:" + id)
						}
						settingsShellLabelFits(t, screen.Find("id:"+id), screen.Find(panel).Bounds())
					}
					reveal("id:provider-usage-error")
					errorView := screen.Find("id:provider-usage-error")
					bounds, viewport := errorView.Bounds(), screen.Find("id:provider-scroll").Bounds()
					if errorView.Text != problem || errorView.MaxLines != 0 || bounds.Size.Height <= 0 || viewport.Size.Height < viewkit.PanelLineHeight*core.Points(scale) {
						t.Error("the failed usage save has no complete readable error and editable viewport")
					}
					if bounds.Origin.X < viewport.Origin.X-1 || bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 || bounds.Origin.Y < viewport.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
						t.Errorf("the complete usage save error is outside its form viewport: text=%v viewport=%v", bounds, viewport)
					}
					page := screen.Find(panel).Bounds()
					if bounds.Origin.Y < page.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > page.Origin.Y+page.Size.Height+1 {
						t.Error("the usage save error escapes its editor surface")
					}
					if t.Failed() {
						return
					}
					if (scale == 2 && !embedded && height == 640) || (scale == 1 && embedded && height == 640) {
						shot(screen, fmt.Sprintf("ui-audit/provider-usage-save-failure-font%g-embedded-%t-height%g", scale, embedded, height))
					}
					reveal("id:provider-usage-baseUrl")
					screen.Focus("id:provider-usage-baseUrl")
					screen.Key("mod+end")
					const suffix = "/recovered"
					screen.Type("id:provider-usage-baseUrl", suffix)
					if input := screen.Find("id:provider-usage-baseUrl"); uint64(input.ID) != ids["baseUrl"] || !input.Focused || input.Text != fields[0].value+suffix {
						t.Error("the failed usage save did not retain continued editing")
					}
					if err := os.Remove(path); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(path, originalBytes, 0o600); err != nil {
						t.Fatal(err)
					}
					if embedded {
						reveal("id:provider-usage-save")
					}
					screen.Press("id:provider-usage-save")
					screen.WaitUntil(5*time.Second, func() bool {
						saved := false
						onNativeUI(t, screen, a, func() {
							h := a.providerManagerState()
							f := h.usage
							saved = !h.busy.GetUntracked() && !f.dirty.GetUntracked() && f.problem.GetUntracked() == ""
						})
						return saved
					})
					cfg, found, err := loadUsageProbeConfig(providerID)
					if err != nil || !found {
						t.Fatalf("retrying usage save lost its saved entry: found=%t err=%v", found, err)
					}
					onNativeUI(t, screen, a, func() {
						want, err := a.providerManagerState().usage.config()
						if err != nil || !reflect.DeepEqual(cfg, want) {
							t.Errorf("retrying usage save lost the corrected draft: err=%v", err)
						}
					})
					if cfg.BaseURL != fields[0].value+suffix || cfg.APIKey != fields[1].value || cfg.ValuePath != fields[2].value || cfg.CurrencyPath != fields[3].value || cfg.TimeoutSecs != 25 || cfg.IntervalMinutes == nil || *cfg.IntervalMinutes != 0 || cfg.Enabled == nil || *cfg.Enabled || cfg.Template != "general" {
						t.Error("retrying usage save changed an edited value or its query configuration")
					}
					for key, beforeID := range ids {
						if inputs := screen.QueryMounted("id:provider-usage-" + key); len(inputs) != 1 || uint64(inputs[0].ID) != beforeID {
							t.Errorf("retrying usage save replaced an input: key=%s", key)
						}
					}
					if got, found, err := loadUsageProbeConfig(otherID); err != nil || !found || !reflect.DeepEqual(got, other) {
						t.Errorf("retrying usage save changed another provider: found=%t err=%v", found, err)
					}
					doc, err = readUsageProbeDocument()
					if err != nil || doc["future"] != "root-untouched" || usageProbeGet(doc, "providers."+providerID+".future") != "provider-untouched" {
						t.Errorf("retrying usage save changed unknown configuration: err=%v", err)
					}
					chat, err := os.ReadFile(modelsJSONPath())
					if err != nil || !bytes.Equal(chat, connectionBytes) {
						t.Errorf("retrying usage save changed chat configuration: err=%v", err)
					}
					if errors := screen.QueryMounted("id:provider-usage-error"); len(errors) != 1 || errors[0].Text != "" {
						t.Error("successful usage save retry left its old error visible")
					}
				})
			}
		}
	}
}
