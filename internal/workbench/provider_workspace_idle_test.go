//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestProviderWorkspaceKeepsIdleListsAndEmptyStateReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, empty := range []bool{false, true} {
			for _, height := range []core.Points{640, 520} {
				t.Run(fmt.Sprintf("font%g/empty=%t/height%g", scale, empty, height), func(t *testing.T) {
					a, screen := welcomeLayoutFixture(t, scale, false, false)
					screen.Resize(960, height)
					const first = "idle-provider-00"
					if !empty {
						if err := writeProviderConfig(providerConfig{ID: first, API: "openai-completions", BaseURL: "https://idle.example.invalid/v1"}, true); err != nil {
							t.Fatal(err)
						}
					}
					onNativeUI(t, screen, a, func() {
						a.openSettingsPane()
						a.openSettingsSection("models")
						if !empty {
							a.refreshProviders()
						}
					})
					if !empty {
						screen.WaitUntil(5*time.Second, func() bool {
							return len(screen.QueryMounted("id:provider-card-"+first)) == 1
						})
						onNativeUI(t, screen, a, func() {
							providers := make([]providerInfo, 40)
							for i := range providers {
								providers[i] = providerInfo{ID: fmt.Sprintf("idle-provider-%02d", i), API: "openai-completions", BaseURL: "https://idle.example.invalid/v1", Configured: true}
							}
							a.providers.Set(providers)
						})
					}
					screen.Settle()
					sidebar := screen.FindMounted("id:provider-sidebar").Bounds()
					if sidebar.Size.Height < viewkit.PanelControlSize*core.Points(scale) {
						t.Fatalf("idle provider list has no readable viewport: sidebar=%v scale=%g", sidebar, scale)
					}
					if !empty {
						card := screen.FindMounted("id:provider-card-" + first).Bounds()
						if sidebar.Size.Height < card.Size.Height+viewkit.PanelInset {
							t.Fatalf("idle provider list cannot show one complete card: sidebar=%v card=%v", sidebar, card)
						}
					}
					revealEmbeddedProviderControl(t, screen, "id:provider-workspace-guidance")
					if empty {
						checkIdleProviderEmptyState(t, screen, apptext.T("还没有供应商。添加连接后，获取模型列表或手动添加模型，即可开始使用。"))
					} else {
						if len(screen.QueryMounted("id:provider-card-idle-provider-29")) != 1 || len(screen.QueryMounted("id:provider-card-idle-provider-30")) != 0 {
							t.Fatal("idle provider list lost its initial 30-card rendering budget")
						}
						revealEmbeddedProviderControl(t, screen, "id:provider-load-more")
						screen.Press("id:provider-load-more")
						if len(screen.QueryMounted("id:provider-card-idle-provider-39")) != 1 {
							t.Fatal("loading more providers did not reveal the remaining cards")
						}
						revealEmbeddedProviderControl(t, screen, "id:provider-select-idle-provider-39")
						screen.Press("id:provider-select-idle-provider-39")
						onNativeUI(t, screen, a, func() {
							if !a.providerManager.selectedProviders.GetUntracked()["idle-provider-39"] || a.providerOpen.GetUntracked() {
								t.Error("selecting an idle provider failed or unexpectedly opened its editor")
							}
						})
						revealEmbeddedProviderControl(t, screen, "id:provider-filter")
						filterID := screen.Find("id:provider-filter").ID
						screen.Type("id:provider-filter", "aucun-resultat")
						revealEmbeddedProviderControl(t, screen, "id:provider-workspace-guidance")
						checkIdleProviderEmptyState(t, screen, apptext.T("没有匹配的供应商，可清空搜索或添加新的供应商。"))
						revealEmbeddedProviderControl(t, screen, "id:provider-filter")
						screen.Clear("id:provider-filter")
						if screen.Find("id:provider-filter").ID != filterID || len(screen.QueryMounted("id:provider-card-idle-provider-29")) != 1 || len(screen.QueryMounted("id:provider-card-idle-provider-30")) != 0 {
							t.Error("clearing the filter replaced its input or did not reset the rendering budget")
						}
						onNativeUI(t, screen, a, func() {
							if !a.providerManager.selectedProviders.GetUntracked()["idle-provider-39"] {
								t.Error("filtering discarded the existing provider selection")
							}
						})
					}
					if nsgotest.Target() == "windows" && ((scale == 2 && empty && height == 640) || (scale == 1 && !empty && height == 640)) {
						revealEmbeddedProviderControl(t, screen, "id:provider-workspace-guidance")
						shot(screen, fmt.Sprintf("ui-audit/provider-idle-font%g-empty-%t-height%g", scale, empty, height))
					}
					if !empty {
						revealEmbeddedProviderControl(t, screen, "id:provider-configure-"+first)
						screen.Press("id:provider-configure-" + first)
						screen.WaitUntil(5*time.Second, func() bool {
							ready := false
							onNativeUI(t, screen, a, func() {
								ready = a.providerOpen.GetUntracked() && a.providerID.GetUntracked() == first && a.providerManager.embedded.GetUntracked() && !a.providerManager.loading.GetUntracked()
							})
							return ready
						})
						revealEmbeddedProviderControl(t, screen, "id:provider-cancel")
						screen.Press("id:provider-cancel")
						screen.WaitForGone("id:provider-dialog", 5*time.Second)
						if screen.FindMounted("id:provider-sidebar").Bounds().Size.Height < viewkit.PanelControlSize*core.Points(scale) {
							t.Error("closing the editor collapsed the idle provider list again")
						}
					}
				})
			}
		}
	}
}

func checkIdleProviderEmptyState(t *testing.T, screen *nsgotest.App, message string) {
	t.Helper()
	empty := screen.FindMounted("id:provider-empty")
	if empty.Text != message || empty.MaxLines != 0 {
		t.Errorf("the idle provider empty state lost its complete message: text=%q maxLines=%d", empty.Text, empty.MaxLines)
	}
	sidebar := screen.Find("id:provider-sidebar")
	viewport, bounds := sidebar.Bounds(), empty.Bounds()
	if bounds.Size.Width <= 0 || bounds.Origin.X < viewport.Origin.X-1 || bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
		t.Errorf("the idle empty state escapes its scrollbar inset: text=%v viewport=%v", bounds, viewport)
	}
	if span := sidebar.Content.Height - viewport.Size.Height; sidebar.Offset.Y < span-1 {
		screen.Scroll("id:provider-sidebar", span-sidebar.Offset.Y)
	}
	viewport = screen.Find("id:provider-sidebar").Bounds()
	bounds = screen.FindMounted("id:provider-empty").Bounds()
	if bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height-viewkit.PanelInset+1 {
		t.Errorf("the end of the empty provider message is unreachable: text=%v viewport=%v", bounds, viewport)
	}
	placeholder := screen.FindMounted("id:provider-workspace-empty").Bounds()
	guidance := screen.FindMounted("id:provider-workspace-guidance").Bounds()
	if guidance.Size.Width <= 0 || guidance.Origin.X < placeholder.Origin.X-1 || guidance.Origin.Y < placeholder.Origin.Y-1 ||
		guidance.Origin.X+guidance.Size.Width > placeholder.Origin.X+placeholder.Size.Width+1 || guidance.Origin.Y+guidance.Size.Height > placeholder.Origin.Y+placeholder.Size.Height+1 {
		t.Errorf("the idle workspace clips its provider-selection guidance: text=%v container=%v", guidance, placeholder)
	}
	revealEmbeddedProviderControl(t, screen, "id:provider-workspace-guidance")
	settingsShellLabelFits(t, screen.Find("id:provider-workspace-guidance"), screen.Find("id:settings-content").Bounds())
}
