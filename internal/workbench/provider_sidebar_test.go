//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"math"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

func TestProviderSidebarWholeCardSelectsWithoutStealingActions(t *testing.T) {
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
	screen.Press("id:provider-open-second")
	screen.WaitFor("id:provider-model-add-manual-second", 5*time.Second)
	card := screen.Find("id:provider-card-fixture").Bounds()
	screen.PressAt("id:provider-card-fixture", core.Point{X: card.Size.Width - 4, Y: card.Size.Height - 4})
	onNativeUI(t, screen, a, func() {
		if a.providerID.GetUntracked() != "fixture" {
			t.Fatalf("pressing the card's trailing padding did not select its provider: %q", a.providerID.GetUntracked())
		}
	})
	screen.WaitFor("id:provider-model-fixture-chat", 5*time.Second)

	screen.Press("id:provider-select-second")
	onNativeUI(t, screen, a, func() {
		if a.providerID.GetUntracked() != "fixture" || !a.providerManager.selectedProviders.GetUntracked()["second"] {
			t.Error("a bulk-selection checkbox also navigated to its provider")
		}
	})
	screen.Press("id:provider-configure-second")
	screen.WaitFor("id:provider-base", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		if a.providerID.GetUntracked() != "second" || a.providerManager.tab.GetUntracked() != "connection" {
			t.Error("the card intercepted its connection action")
		}
	})
	screen.Press("id:provider-usage-fixture")
	screen.WaitFor("id:provider-usage-enabled", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		if a.providerID.GetUntracked() != "fixture" || a.providerManager.tab.GetUntracked() != "usage" {
			t.Error("the card intercepted its usage action")
		}
	})
}

func TestProviderSidebarKeepsFullHeightAndSingleLineActions(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, a, func() { a.openSettingsPane(); a.openSettingsSection("models") })
	screen.WaitFor("id:provider-open-fixture", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		providers := append([]providerInfo(nil), a.providers.GetUntracked()...)
		for i := 0; i < 12; i++ {
			providers = append(providers, providerInfo{ID: fmt.Sprintf("long-provider-name-%02d", i), Configured: true})
		}
		a.providers.Set(providers)
	})
	for _, width := range []core.Points{1520, 900} {
		screen.Resize(width, 640)
		screen.Press("id:provider-expand-fixture")
		screen.WaitFor("id:provider-delete-fixture", 5*time.Second)
		workspace := screen.Find("id:provider-workspace").Bounds()
		sidebar := screen.Find("id:provider-sidebar").Bounds()
		if math.Abs(float64(sidebar.Size.Height-workspace.Size.Height)) > 1 {
			t.Fatalf("sidebar does not fill the workspace at width %.0f: sidebar=%+v workspace=%+v", width, sidebar, workspace)
		}
		checkRow := func(ids ...string) {
			t.Helper()
			first := screen.Find("id:" + ids[0]).Bounds()
			for _, id := range ids {
				action := screen.Find("id:" + id).Bounds()
				if math.Abs(float64(action.Origin.Y-first.Origin.Y)) > 1 || action.Origin.X+action.Size.Width > sidebar.Origin.X+sidebar.Size.Width-viewkit.PanelInset {
					t.Fatalf("provider action wrapped or overlaps the scrollbar at width %.0f: %s=%+v first=%+v sidebar=%+v", width, id, action, first, sidebar)
				}
			}
		}
		checkRow("provider-configure-fixture", "provider-manage-models-fixture", "provider-usage-fixture", "provider-expand-fixture")
		checkRow("provider-order-up-fixture", "provider-order-down-fixture", "provider-clone-fixture", "provider-delete-fixture")
		screen.Press("id:provider-select-fixture")
		after := screen.Find("id:provider-sidebar").Bounds()
		if after != sidebar {
			t.Fatalf("bulk selection moved or shortened the provider list at width %.0f: before=%+v after=%+v", width, sidebar, after)
		}
		shot(screen, fmt.Sprintf("providers/sidebar-%.0f", width))
		screen.Press("id:provider-clear-selection")
		screen.Press("id:provider-expand-fixture")
		screen.Scroll("id:provider-sidebar", 10000)
		last := screen.Find("id:provider-expand-long-provider-name-11").WindowFrame()
		viewport := screen.Find("id:provider-sidebar").WindowFrame()
		if last.Origin.Y < viewport.Origin.Y || last.Origin.Y+last.Size.Height > viewport.Origin.Y+viewport.Size.Height-viewkit.PanelInset {
			t.Fatalf("last provider's actions cannot be reached at width %.0f: action=%+v viewport=%+v", width, last, viewport)
		}
		screen.Scroll("id:provider-sidebar", -10000)
	}
}
