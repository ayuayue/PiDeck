//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
)

func TestProviderWorkspaceProtectsDraftsAndKeepsActionsVisible(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	if err := writeProviderConfig(providerConfig{ID: "second", API: "openai-completions", BaseURL: "https://example.invalid/v1"}, true); err != nil {
		t.Fatal(err)
	}
	onNativeUI(t, screen, a, func() {
		a.openSettingsPane()
		a.openSettingsSection("models")
		a.refreshProviders()
	})
	screen.WaitFor("id:provider-open-second", 5*time.Second)
	screen.Press("id:provider-configure-fixture")
	screen.WaitFor("id:provider-base", 5*time.Second)
	if len(screen.Query("id:provider-workspace")) != 1 || len(screen.Query("id:provider-dialog")) != 1 {
		t.Fatal("provider editor must be embedded beside the provider list")
	}
	screen.Type("id:provider-key", "draft-only")
	screen.Press("id:provider-open-second")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-cancel")
	onNativeUI(t, screen, a, func() {
		if a.providerID.GetUntracked() != "fixture" || a.providerKeySig.GetUntracked() != "draft-only" {
			t.Error("canceling navigation replaced an unsaved provider draft")
		}
	})
	// Opening another tab for this provider must keep the connection draft.
	screen.Press("id:provider-manage-models-fixture")
	screen.WaitFor("id:provider-model-fixture-chat", 5*time.Second)
	screen.Resize(900, 640)
	row := screen.Find("id:provider-model-row-fixture-chat").Bounds()
	scroll := screen.Find("id:provider-scroll").Bounds()
	more := screen.Find("id:provider-model-more-fixture-chat").Bounds()
	if row.Origin.X < scroll.Origin.X || more.Origin.X+more.Size.Width > scroll.Origin.X+scroll.Size.Width-viewkit.PanelInset || more.Origin.Y < scroll.Origin.Y || more.Origin.Y+more.Size.Height > scroll.Origin.Y+scroll.Size.Height {
		t.Fatalf("model actions are clipped or overlap the scrollbar: row=%+v, action=%+v, scroll=%+v", row, more, scroll)
	}
	screen.Press("id:models-tab-usage")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-cancel")
	screen.WaitFor("id:provider-model-fixture-chat", 5*time.Second)
	screen.Press("id:provider-open-second")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-ok")
	screen.WaitFor("id:provider-model-add-manual-second", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		if a.providerID.GetUntracked() != "second" || !a.providerManager.embedded.GetUntracked() {
			t.Error("confirmed navigation failed to open the selected provider inline")
		}
	})
	cfg, _, _, err := readProviderConnection("fixture")
	if err != nil || cfg.APIKey != "" {
		t.Fatalf("navigation persisted an unsaved API key: err=%v", err)
	}
}

func TestProviderUsageOverviewSharesCacheAndRefreshesOnDemand(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		io.WriteString(w, `{"balance":12.5,"unit":"USD"}`)
	}))
	defer server.Close()
	if err := saveUsageProbeConfig("fixture", usageProbeConfig{Enabled: usageProbeTestEnabled(), Template: "general", APIKey: "fixture-only", BaseURL: server.URL, IntervalMinutes: intPtr(0)}); err != nil {
		t.Fatal(err)
	}
	onNativeUI(t, screen, a, func() { a.openSettingsPane(); a.openSettingsSection("models") })
	screen.Press("id:models-tab-usage")
	screen.WaitFor("id:provider-quota-refresh-fixture", 5*time.Second)
	if requests.Load() != 0 {
		t.Fatal("opening the overview issued a provider request")
	}
	screen.Press("id:provider-quota-refresh-fixture")
	screen.WaitFor("text:余额 12.50 USD", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		v := a.quotaFor("fixture").view.GetUntracked()
		if v.Result.Summary != "余额 12.50 USD" || v.Updated.IsZero() || v.Busy {
			t.Errorf("overview did not update the shared quota cache: %+v", v)
		}
	})
	screen.Press("id:models-tab-tools")
	screen.WaitFor("id:tool-commit-card", 5*time.Second)
	screen.Press("id:models-tab-usage")
	screen.WaitFor("text:余额 12.50 USD", 5*time.Second)
	if requests.Load() != 1 {
		t.Fatalf("returning to the overview queried again: %d requests", requests.Load())
	}
	screen.Press("id:provider-quota-config-fixture")
	screen.WaitFor("id:provider-usage-preview", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		if a.providerManager.page.GetUntracked() != "providers" || !a.providerManager.embedded.GetUntracked() {
			t.Error("quota configuration did not open inline in the provider workspace")
		}
		a.openSettingsSection("general")
		a.testProviderUsage()
		if a.providerManager.usage.busy.GetUntracked() {
			t.Error("offscreen inline usage editor started a refresh")
		}
	})
}

func TestProviderWorkspaceNarrowLongLists(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	models := []modelConfig{{ID: "fixture-chat", Name: strings.Repeat("Long model name ", 12)}}
	for i := 1; i < 42; i++ {
		models = append(models, modelConfig{ID: fmt.Sprintf("fixture-%02d", i)})
	}
	cfg := providerConfig{ID: "long-models", API: "openai-completions", BaseURL: "https://example.invalid/v1", Models: models}
	if err := writeProviderConfig(cfg, true); err != nil {
		t.Fatal(err)
	}
	providers := []providerInfo{{ID: cfg.ID, API: cfg.API, BaseURL: cfg.BaseURL, Models: models, Configured: true}}
	for i := 0; i < 12; i++ {
		providers = append(providers, providerInfo{ID: fmt.Sprintf("long-provider-name-%02d", i), Configured: true})
	}
	onNativeUI(t, screen, a, func() {
		a.openSettingsPane()
		a.openSettingsSection("models")
		a.providers.Set(providers)
		a.openProviderWorkspace(cfg.ID, "models")
	})
	screen.Resize(900, 640)
	screen.WaitFor("id:provider-model-more-fixture-chat", 5*time.Second)
	viewport := screen.Find("id:provider-scroll").Bounds()
	action := screen.Find("id:provider-model-more-fixture-chat").Bounds()
	if action.Origin.X+action.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset || action.Origin.Y < viewport.Origin.Y || action.Origin.Y+action.Size.Height > viewport.Origin.Y+viewport.Size.Height {
		t.Fatalf("long model name pushed actions outside the viewport: action=%+v viewport=%+v", action, viewport)
	}
	sidebar := screen.Find("id:provider-sidebar").Bounds()
	providerAction := screen.Find("id:provider-expand-long-models").Bounds()
	if providerAction.Origin.X+providerAction.Size.Width > sidebar.Origin.X+sidebar.Size.Width-viewkit.PanelInset {
		t.Fatalf("provider actions overlap the sidebar scrollbar: action=%+v sidebar=%+v", providerAction, sidebar)
	}
	if len(screen.Query("id:provider-model-row-fixture-41")) != 0 {
		t.Fatal("model list rendered rows beyond its initial window")
	}
	screen.Scroll("id:provider-scroll", 4000)
	screen.Press("id:provider-model-load-more")
	screen.WaitFor("id:provider-model-row-fixture-41", 5*time.Second)
}
