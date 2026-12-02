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

func TestDrawerTabsKeepScaledLabelsInsidePanel(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, width := range []core.Points{260, 316, 460} {
			t.Run(fmt.Sprintf("font%g/width%g", scale, width), func(t *testing.T) {
				a, screen := welcomeLayoutFixture(t, scale, false, true)
				onNativeUI(t, screen, a, func() { a.drawerWidth.Set(width) })
				screen.Settle()
				ids := []string{"drawer-tab-overview", "drawer-tab-files", "drawer-tab-git"}
				mounted := make([]uint64, len(ids))
				for i, id := range ids {
					mounted[i] = uint64(screen.Find("id:" + id).ID)
				}
				for _, count := range []int{0, 1, 12345} {
					t.Run(fmt.Sprintf("count%d", count), func(t *testing.T) {
						onNativeUI(t, screen, a, func() { a.git.state.Set(gitState{Files: make([]gitFile, count)}) })
						screen.Settle()
						panel := screen.Find("id:right-panel").Bounds()
						close := screen.Find("id:drawer-close")
						drawerTabFits(t, close, panel)
						for i, id := range ids {
							tab := screen.Find("id:" + id)
							drawerTabFits(t, tab, panel)
							if uint64(tab.ID) != mounted[i] {
								t.Errorf("updating the Git count remounted %s", id)
							}
							if edge := tab.Bounds().Origin.X + tab.Bounds().Size.Width; edge > close.Bounds().Origin.X+1 {
								t.Errorf("%s overlaps the close action: tab=%v close=%v", id, tab.Bounds(), close.Bounds())
							}
						}
						if count > 0 && len(screen.QueryMounted("id:drawer-tab-git >> text:"+fmt.Sprint(count))) != 1 {
							t.Error("the Git tab lost its live change count")
						}
						if scale == 2 && count == 12345 {
							shot(screen, fmt.Sprintf("ui-audit/drawer-tabs-width-%g", width))
						}
						if scale == 2 && width == 260 && count == 12345 {
							for _, hint := range []struct{ selector, text string }{
								{"id:drawer-tab-overview", apptext.T("概览")},
								{"id:drawer-tab-git >> text:12345", "12345"},
							} {
								screen.Hover(hint.selector)
								screen.Advance(600 * time.Millisecond)
								screen.WaitUntil(5*time.Second, func() bool {
									return len(screen.Query("text:"+hint.text)) == 2
								})
							}
							screen.Hover("id:content")
						}
					})
				}
				screen.Focus("id:drawer-tab-overview")
				for _, tab := range []string{"files", "git", "overview"} {
					screen.Key("right")
					onNativeUI(t, screen, a, func() {
						if got := a.drawerTab.GetUntracked(); got != tab {
							t.Errorf("keyboard selected drawer tab %q, want %q", got, tab)
						}
					})
					if !screen.Find("id:drawer-tab-" + tab).Focused {
						t.Errorf("keyboard did not focus the %s tab", tab)
					}
				}
				screen.Press("id:drawer-close")
				screen.WaitForGone("id:drawer-tabs", 5*time.Second)
				screen.Press("id:drawer-toggle")
				screen.WaitFor("id:drawer-tabs", 5*time.Second)
				onNativeUI(t, screen, a, func() {
					if !a.drawer.GetUntracked() || a.drawerTab.GetUntracked() != "overview" {
						t.Error("reopening the drawer changed its selected tab")
					}
				})
			})
		}
	}
}

func drawerTabFits(t *testing.T, control *nsgotest.View, panel core.Bounds) {
	t.Helper()
	bounds := control.Bounds()
	if bounds.Size.Width <= 0 || bounds.Size.Height <= 0 || bounds.Origin.X < panel.Origin.X+viewkit.PanelInset-1 ||
		bounds.Origin.X+bounds.Size.Width > panel.Origin.X+panel.Size.Width-viewkit.PanelInset+1 ||
		bounds.Origin.Y < panel.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > panel.Origin.Y+panel.Size.Height+1 {
		t.Errorf("drawer tab escapes its panel: label=%q control=%v panel=%v", control.Props.Label, bounds, panel)
	}
	var check func(*nsgotest.View, core.Bounds)
	check = func(node *nsgotest.View, parent core.Bounds) {
		if len(node.Children) == 0 && node.Text != "" {
			text := node.Bounds()
			if text.Size.Width <= 0 || text.Origin.X < bounds.Origin.X-1 || text.Origin.Y < bounds.Origin.Y-1 ||
				text.Origin.X+text.Size.Width > bounds.Origin.X+bounds.Size.Width+1 || text.Origin.Y+text.Size.Height > bounds.Origin.Y+bounds.Size.Height+1 ||
				text.Origin.X < parent.Origin.X-1 || text.Origin.Y < parent.Origin.Y-1 ||
				text.Origin.X+text.Size.Width > parent.Origin.X+parent.Size.Width+1 || text.Origin.Y+text.Size.Height > parent.Origin.Y+parent.Size.Height+1 {
				t.Errorf("drawer tab clips its label: label=%q text=%q control=%v container=%v textBounds=%v", control.Props.Label, node.Text, bounds, parent, text)
			}
		}
		for _, child := range node.Children {
			check(child, node.Bounds())
		}
	}
	check(control, bounds)
}
