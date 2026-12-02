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

func TestOverviewUsageKeepsScaledValuesReadable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, width := range []core.Points{260, 316, 460} {
			t.Run(fmt.Sprintf("font%g/width%g", scale, width), func(t *testing.T) {
				a, screen := welcomeLayoutFixture(t, scale, false, true)
				screen.Press("id:welcome-chat")
				screen.WaitFor("id:overview-scroll", 5*time.Second)
				var s *session
				onNativeUI(t, screen, a, func() { s = a.active(); a.drawerWidth.Set(width) })
				for _, reported := range []bool{true, false} {
					t.Run(fmt.Sprintf("reported=%t", reported), func(t *testing.T) {
						spend := usageInfo{Input: 2345, Output: 678, CacheRead: 901, CacheWrite: 12, Total: 3936, Cost: 0.0042}
						perf := replyPerf{}
						tools := 0
						onNativeUI(t, screen, a, func() {
							s.usage.Set(spend)
							if reported {
								spend = usageInfo{Input: 1234567, Output: 23456, CacheRead: 345678, Total: 1603701, Cost: 1234567.89}
								perf = replyPerf{HasHit: true, HitLast: 93.5, HitSum: 167, HitCount: 2}
								tools = 1234567890
								s.stats.Set(sessionStats{Known: true, Tokens: spend, ToolCalls: tools})
							} else {
								s.stats.Set(sessionStats{})
							}
							s.perf.Set(perf)
							a.setPanelOpen(s, panelOverviewUsage, false)
						})
						screen.Settle()
						screen.ScrollIntoView("id:overview-usage-toggle")
						screen.Focus("id:overview-usage-toggle")
						screen.Key("return")
						onNativeUI(t, screen, a, func() {
							if !a.panelOpen(s, panelOverviewUsage, false) {
								t.Error("keyboard did not expand usage details")
							}
						})
						viewport := screen.Find("id:overview-scroll").Bounds()
						for _, tile := range []struct{ id, label, value string }{
							{"cost", "费用", viewkit.Credits(spend.Cost)}, {"tools", "工具调用", fmt.Sprint(tools)},
							{"input", "输入", viewkit.Tokens(spend.Input)}, {"output", "输出", viewkit.Tokens(spend.Output)},
							{"cache-hit", "缓存命中", cacheShareText(perf)}, {"cache-read", "缓存读", viewkit.Tokens(spend.CacheRead)},
						} {
							screen.ScrollIntoView("id:overview-usage-" + tile.id)
							overviewUsageTileFits(t, screen, apptext.T(tile.label), tile.value, viewport)
						}
						capture := reported && ((scale == 2 && width == 260) || (scale == 1 && width == 316))
						if capture {
							shot(screen, fmt.Sprintf("ui-audit/overview-usage-font%g-width%g-details", scale, width))
						}
						if scale == 2 && width == 260 && reported {
							value := viewkit.Credits(spend.Cost)
							selector := "id:overview-content >> text:" + value + " >> nth=0"
							screen.ScrollIntoView(selector)
							before := overviewUsageExactTexts(screen, value)
							screen.Hover(selector)
							screen.Advance(600 * time.Millisecond)
							screen.WaitUntil(5*time.Second, func() bool { return overviewUsageExactTexts(screen, value) == before+1 })
							screen.Hover("id:content")
						}
						if capture {
							screen.ScrollIntoView("id:overview-content >> text:" + viewkit.Credits(spend.Cost) + " >> nth=0")
							shot(screen, fmt.Sprintf("ui-audit/overview-usage-font%g-width%g-totals", scale, width))
						}
						screen.ScrollIntoView("id:overview-usage-toggle")
						screen.Press("id:overview-usage-toggle")
						onNativeUI(t, screen, a, func() {
							if a.panelOpen(s, panelOverviewUsage, false) {
								t.Error("pointer did not collapse usage details")
							}
						})
						for _, node := range screen.QueryMounted("id:overview-content >> text:" + apptext.T("输入")) {
							if node.Text == apptext.T("输入") {
								t.Error("collapsed usage retained an input tile")
							}
						}
					})
				}
			})
		}
	}
}

func overviewUsageExactTexts(screen *nsgotest.App, text string) int {
	count := 0
	for _, node := range screen.Query("text:" + text) {
		if node.Text == text {
			count++
		}
	}
	return count
}

func overviewUsageTileFits(t *testing.T, screen *nsgotest.App, label, value string, viewport core.Bounds) {
	t.Helper()
	var title *nsgotest.View
	for _, node := range screen.QueryMounted("id:overview-content >> text:" + label) {
		if node.Text == label {
			if title != nil {
				t.Fatalf("usage has multiple %q labels", label)
			}
			title = node
		}
	}
	if title == nil || title.Parent == nil {
		t.Fatalf("usage lost its %q tile", label)
	}
	tile := title.Parent.Bounds()
	if tile.Size.Width <= 0 || tile.Origin.X < viewport.Origin.X-1 ||
		tile.Origin.X+tile.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 ||
		tile.Origin.Y < viewport.Origin.Y-1 || tile.Origin.Y+tile.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
		t.Errorf("usage tile escapes its scroll viewport: label=%q tile=%v viewport=%v", label, tile, viewport)
	}
	found := false
	var check func(*nsgotest.View)
	check = func(node *nsgotest.View) {
		if len(node.Children) == 0 && node.Text != "" {
			bounds := node.Bounds()
			if bounds.Size.Width <= 0 || bounds.Origin.X < tile.Origin.X-1 || bounds.Origin.Y < tile.Origin.Y-1 ||
				bounds.Origin.X+bounds.Size.Width > tile.Origin.X+tile.Size.Width+1 ||
				bounds.Origin.Y+bounds.Size.Height > tile.Origin.Y+tile.Size.Height+1 {
				t.Errorf("usage tile clips its text: label=%q text=%q tile=%v bounds=%v", label, node.Text, tile, bounds)
			}
			if node.Text == value {
				found = true
				if title.Bounds().Origin.Y+title.Bounds().Size.Height > bounds.Origin.Y+1 {
					t.Errorf("usage label overlaps its value: label=%q labelBounds=%v valueBounds=%v", label, title.Bounds(), bounds)
				}
			}
		}
		for _, child := range node.Children {
			check(child)
		}
	}
	check(title.Parent)
	if !found {
		t.Errorf("usage tile %q does not show %q", label, value)
	}
}
