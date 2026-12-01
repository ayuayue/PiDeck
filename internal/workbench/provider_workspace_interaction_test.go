//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
)

func TestProviderWorkspaceModelFilterSurvivesAsyncStatus(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, a, func() {
		a.openSettingsPane()
		a.openSettingsSection("models")
		a.openProviderWorkspace("fixture", "models")
	})
	const filter = "id:provider-model-filter"
	screen.WaitFor(filter, 5*time.Second)
	screen.Type(filter, "fixture")
	screen.Select(filter, 1, 4)
	before := *screen.Find(filter)
	for _, update := range []func(){
		func() { a.providerTest.Set("HTTP 200") },
		func() { a.providerFetchBusy.Set(true) },
		func() { a.providerFetchBusy.Set(false); a.providerFetchError.Set("request failed") },
		func() { a.providerFetchError.Set(""); a.providerFetchedModels.Set([]modelConfig{{ID: "remote"}}) },
	} {
		onNativeUI(t, screen, a, update)
		after := screen.Find(filter)
		if after.ID != before.ID || !after.Focused || after.Selection != before.Selection {
			t.Fatalf("model status replaced the active filter: before=%+v after=%+v", before.Selection, after.Selection)
		}
	}
	screen.Compose(filter, "模型")
	onNativeUI(t, screen, a, func() { a.providerTest.Set("HTTP 201") })
	if got := screen.Find(filter); got.ID != before.ID || !got.Focused || got.Composing != "模型" {
		t.Fatalf("model status interrupted input composition: focused=%v composing=%q", got.Focused, got.Composing)
	}
}

func TestProviderWorkspaceNamesHaveKeyboardFocusAndActivation(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, a, func() { a.openSettingsPane(); a.openSettingsSection("models") })
	screen.WaitFor("id:provider-open-fixture", 5*time.Second)
	screen.Focus("id:provider-open-fixture")
	if screen.Find("id:provider-open-fixture").Style.Outline == (core.Outline{}) {
		t.Fatal("provider name has no visible keyboard focus ring")
	}
	screen.Key("Return")
	screen.WaitFor("id:provider-model-fixture-chat", 5*time.Second)
	screen.Focus("id:provider-model-fixture-chat")
	if screen.Find("id:provider-model-fixture-chat").Style.Outline == (core.Outline{}) {
		t.Fatal("model name has no visible keyboard focus ring")
	}
	screen.Key("Space")
	screen.WaitFor("id:provider-model-id", 5*time.Second)
}

func TestProviderWorkspaceProviderListsAreWindowed(t *testing.T) {
	for _, page := range []string{"providers", "usage"} {
		t.Run(page, func(t *testing.T) {
			a, screen := startNativeSettingsApp(t)
			onNativeUI(t, screen, a, func() { a.openSettingsPane(); a.openSettingsSection("models") })
			screen.WaitFor("id:provider-open-fixture", 5*time.Second)
			var providers []providerInfo
			for i := 0; i < 42; i++ {
				providers = append(providers, providerInfo{ID: fmt.Sprintf("provider-%02d", i), Configured: true})
			}
			onNativeUI(t, screen, a, func() { a.providers.Set(providers); a.providerManager.page.Set(page) })
			prefix, load, scroll := "provider-card-", "provider-load-more", "provider-sidebar"
			if page == "usage" {
				prefix, load, scroll = "provider-quota-", "provider-quota-load-more", "settings-content"
			}
			screen.WaitFor("id:"+prefix+"provider-00", 5*time.Second)
			if len(screen.Query("id:"+prefix+"provider-41")) != 0 {
				t.Fatal("provider list rendered beyond its initial window")
			}
			screen.Scroll("id:"+scroll, 10000)
			screen.Press("id:" + load)
			screen.WaitFor("id:"+prefix+"provider-41", 5*time.Second)
		})
	}
}

func TestProviderWorkspaceRemoteModelSelectionSurvivesSearchAndPaging(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, a, func() {
		a.openSettingsPane()
		a.openSettingsSection("models")
		a.openProviderWorkspace("fixture", "models")
	})
	screen.WaitFor("id:provider-model-filter", 5*time.Second)
	var models []modelConfig
	for i := 0; i < 42; i++ {
		models = append(models, modelConfig{ID: fmt.Sprintf("remote-%02d", i)})
	}
	onNativeUI(t, screen, a, func() { a.providerFetchedModels.Set(models) })
	screen.WaitFor("id:provider-fetched-model-fixture-remote-00", 5*time.Second)
	if len(screen.Query("id:provider-fetched-model-fixture-remote-41")) != 0 {
		t.Fatal("remote model picker rendered beyond its initial window")
	}
	screen.Press("id:provider-fetched-model-fixture-remote-00")
	screen.Type("id:provider-fetched-filter-fixture", "remote-41")
	screen.Press("id:provider-fetched-model-fixture-remote-41")
	screen.Clear("id:provider-fetched-filter-fixture")
	screen.Scroll("id:provider-scroll", 10000)
	screen.Press("id:provider-fetched-load-more")
	screen.WaitFor("id:provider-fetched-model-fixture-remote-41", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		selected := a.providerFetchedSelected.GetUntracked()
		if !selected["remote-00"] || !selected["remote-41"] || len(selected) != 2 {
			t.Errorf("search/paging changed selected models: %v", selected)
		}
	})
}
