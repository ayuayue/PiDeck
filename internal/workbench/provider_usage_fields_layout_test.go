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

func TestProviderUsageInputsKeepScaledTextAndSavedDraft(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	type layoutCase struct {
		scale    float32
		embedded bool
		height   core.Points
		template string
	}
	var cases []layoutCase
	for _, scale := range []float32{1, 2} {
		for _, embedded := range []bool{false, true} {
			for _, height := range []core.Points{640, 520} {
				cases = append(cases, layoutCase{scale, embedded, height, "general"})
			}
		}
	}
	for _, template := range []string{"newapi", "cookie", "volcengine", "sub2api"} {
		cases = append(cases, layoutCase{2, true, 640, template})
	}
	for _, test := range cases {
		t.Run(fmt.Sprintf("font%g/embedded=%t/height%g/template=%s", test.scale, test.embedded, test.height, test.template), func(t *testing.T) {
			a, screen := welcomeLayoutFixture(t, test.scale, false, false)
			screen.Resize(960, test.height)
			const providerID = "usage-fields-test"
			connection := providerConfig{ID: providerID, API: "openai-completions", BaseURL: "https://chat.example.invalid/v1", APIKey: "USAGE_LAYOUT_CHAT_KEY"}
			if err := writeProviderConfig(connection, true); err != nil {
				t.Fatal(err)
			}
			connectionBytes, err := os.ReadFile(modelsJSONPath())
			if err != nil {
				t.Fatal(err)
			}
			disabled, interval := false, 0
			original := usageProbeConfig{
				Enabled: &disabled, Template: test.template, TimeoutSecs: 10, IntervalMinutes: &interval,
				BaseURL: "https://usage.example.invalid/wallet", APIKey: "USAGE_LAYOUT_KEY",
				AccessToken: "USAGE_LAYOUT_ACCESS_TOKEN", UserID: "100",
				Cookie: "layout=session", CookiePath: "/api/user/self", ValuePath: "data.balance", CurrencyPath: "data.currency",
				AccessKeyID: "USAGE_LAYOUT_ACCESS_ID", SecretAccessKey: "USAGE_LAYOUT_SECRET",
				PanelJWT: "USAGE_LAYOUT_PANEL_TOKEN", PanelRefreshToken: "USAGE_LAYOUT_REFRESH_TOKEN",
			}
			if err := saveUsageProbeConfig(providerID, original); err != nil {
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
			onNativeUI(t, screen, a, func() {
				if test.embedded {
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
				var loaded bool
				onNativeUI(t, screen, a, func() {
					loaded = !a.providerManagerState().loading.GetUntracked() && a.providerManagerState().usage != nil
				})
				return loaded
			})
			onNativeUI(t, screen, a, func() {
				a.providerBalURL.Set("https://legacy.example.invalid/balance")
				a.providerBalPath.Set("data.legacyBalance")
			})
			viewports := screen.QueryMounted("id:provider-scroll")
			if len(viewports) != 1 || viewports[0].Bounds().Size.Height+1 < viewkit.PanelLineHeight*core.Points(test.scale) {
				if len(viewports) == 1 {
					t.Fatalf("usage editor cannot show one scaled input line: viewport=%v scale=%g", viewports[0].Bounds(), test.scale)
				}
				t.Fatalf("usage editor viewport count = %d; want 1", len(viewports))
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
			for _, selector := range []string{"id:provider-balance", "id:provider-usage-template"} {
				reveal(selector)
				settingsShellLabelFits(t, screen.Find(selector), screen.Find(panel).Bounds())
			}
			fields := []struct{ key, value string }{{"baseUrl", "https://edited.example.invalid/wallet"}}
			switch test.template {
			case "newapi":
				fields = append(fields, struct{ key, value string }{"accessToken", "USAGE_EDITED_ACCESS_TOKEN"}, struct{ key, value string }{"userId", "12345"})
			case "cookie":
				fields = append(fields, struct{ key, value string }{"cookie", "layout=edited"}, struct{ key, value string }{"cookiePath", "/api/user/edited"})
			case "volcengine":
				fields = append(fields, struct{ key, value string }{"accessKeyId", "USAGE_EDITED_ACCESS_ID"}, struct{ key, value string }{"secretAccessKey", "USAGE_EDITED_SECRET"})
			case "sub2api":
				fields = append(fields, struct{ key, value string }{"apiKey", "USAGE_EDITED_KEY"}, struct{ key, value string }{"panelJwt", "USAGE_EDITED_PANEL_TOKEN"}, struct{ key, value string }{"panelRefreshToken", "USAGE_EDITED_REFRESH_TOKEN"})
			default:
				fields = append(fields, struct{ key, value string }{"apiKey", "USAGE_EDITED_KEY"})
			}
			if test.template == "general" || test.template == "cookie" {
				fields = append(fields, struct{ key, value string }{"valuePath", "data.editedBalance"}, struct{ key, value string }{"currencyPath", "data.editedCurrency"})
			}
			fields = append(fields, struct{ key, value string }{"timeout", "25"}, struct{ key, value string }{"interval", "0"})
			ids := make(map[string]uint64)
			for i, field := range fields {
				selector := "id:provider-usage-" + field.key
				reveal(selector)
				input := screen.Find(selector)
				ids[field.key] = uint64(input.ID)
				if content := input.Input.Content; content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(test.scale) {
					t.Errorf("usage input clips its scaled text: field=%s content=%v scale=%g", field.key, content, test.scale)
				}
				settingsShellLabelFits(t, input, screen.Find(panel).Bounds())
				screen.Clear(selector)
				screen.Type(selector, field.value)
				if i == 0 {
					screen.Key("mod+end")
					screen.Type(selector, "/continued")
					fields[i].value += "/continued"
				}
				if got := screen.Find(selector); uint64(got.ID) != ids[field.key] || !got.Focused || got.Text != fields[i].value {
					t.Errorf("editing lost the usage field or its draft: field=%s", field.key)
				}
			}
			for _, selector := range []string{"id:provider-balance-url", "id:provider-balance-path"} {
				reveal(selector)
				if input := screen.Find(selector); input.Input.Content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(test.scale) {
					t.Errorf("legacy usage field clips its scaled text: id=%s content=%v", selector, input.Input.Content)
				}
			}
			if cfg, found, err := loadUsageProbeConfig(providerID); err != nil || !found || !reflect.DeepEqual(cfg, original) {
				t.Fatalf("editing usage fields changed the saved configuration: found=%t err=%v", found, err)
			}
			if t.Failed() {
				return
			}
			if (test.scale == 2 && test.embedded && test.height == 520) || (test.scale == 1 && !test.embedded && test.height == 640) {
				shot(screen, fmt.Sprintf("ui-audit/provider-usage-fields-font%g-embedded-%t-height%g", test.scale, test.embedded, test.height))
			}
			if test.embedded {
				reveal("id:provider-usage-save")
			}
			settingsShellLabelFits(t, screen.Find("id:provider-usage-save"), screen.Find(panel).Bounds())
			screen.Press("id:provider-usage-save")
			screen.WaitUntil(5*time.Second, func() bool {
				var saved bool
				onNativeUI(t, screen, a, func() {
					f := a.providerManagerState().usage
					saved = !a.providerManagerState().busy.GetUntracked() && !f.dirty.GetUntracked() && f.problem.GetUntracked() == ""
				})
				return saved
			})
			cfg, found, err := loadUsageProbeConfig(providerID)
			if err != nil || !found {
				t.Fatalf("usage save failed: found=%t err=%v", found, err)
			}
			onNativeUI(t, screen, a, func() {
				want, err := a.providerManagerState().usage.config()
				if err != nil || !reflect.DeepEqual(cfg, want) {
					t.Errorf("saving did not retain the usage draft: err=%v", err)
				}
			})
			for key, before := range ids {
				if inputs := screen.QueryMounted("id:provider-usage-" + key); len(inputs) != 1 || uint64(inputs[0].ID) != before {
					t.Errorf("saving replaced a usage input: field=%s", key)
				}
			}
			doc, err = readUsageProbeDocument()
			if err != nil || doc["future"] != "root-untouched" || usageProbeGet(doc, "providers."+providerID+".future") != "provider-untouched" {
				t.Errorf("usage save changed unrelated configuration: err=%v", err)
			}
			for _, field := range fields {
				key := field.key
				switch key {
				case "timeout":
					key = "timeoutSecs"
				case "interval":
					key = "intervalMinutes"
				}
				if got := usageProbeGet(doc, "providers."+providerID+"."+key); fmt.Sprint(got) != field.value {
					t.Errorf("saving lost an edited usage field: field=%s", key)
				}
			}
			chat, err := os.ReadFile(modelsJSONPath())
			if err != nil || !bytes.Equal(chat, connectionBytes) {
				t.Errorf("usage save changed the chat connection: err=%v", err)
			}
		})
	}
}
