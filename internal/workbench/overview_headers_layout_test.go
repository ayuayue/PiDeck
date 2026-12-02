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

func TestOverviewKeepsScaledHeadingsAndActionsReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, width := range []core.Points{260, 316, 460} {
			t.Run(fmt.Sprintf("font%g/width%g", scale, width), func(t *testing.T) {
				a, screen := welcomeLayoutFixture(t, scale, true, true)
				screen.Press("id:welcome-primary")
				screen.WaitFor("id:overview-scroll", 5*time.Second)
				var s *session
				onNativeUI(t, screen, a, func() {
					s = a.active()
					a.drawerWidth.Set(width)
					var items []todoItem
					for i := range 8 {
						items = append(items, todoItem{Text: fmt.Sprintf("Étape de vérification %d", i), Status: "pending"})
					}
					s.todos.Set(items)
				})
				screen.Settle()
				viewport := screen.Find("id:overview-scroll").Bounds()
				for _, source := range []string{"待办", "资源与用量", "这个会话"} {
					titles := screen.QueryMounted("id:overview-content >> text:" + apptext.T(source))
					if len(titles) != 1 {
						t.Errorf("overview lost its %q heading: got %d", source, len(titles))
						continue
					}
					bounds := titles[0].Bounds()
					if bounds.Size.Width <= 0 || bounds.Origin.X < viewport.Origin.X-1 ||
						bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
						t.Errorf("overview heading escapes its scrollbar inset: text=%q bounds=%v viewport=%v", titles[0].Text, bounds, viewport)
					}
				}
				for _, control := range []struct {
					id   string
					kind string
				}{
					{"overview-todos-all", panelOverviewTodos},
					{"overview-session-toggle", panelOverviewSession},
				} {
					selector := "id:" + control.id
					screen.ScrollIntoView(selector)
					overviewHeadingActionFits(t, screen.FindMounted(selector), viewport)
					screen.Focus(selector)
					screen.Key("return")
					onNativeUI(t, screen, a, func() {
						if !a.panelOpen(s, control.kind, false) {
							t.Errorf("keyboard did not expand %s", control.id)
						}
					})
					screen.ScrollIntoView(selector)
					overviewHeadingActionFits(t, screen.FindMounted(selector), viewport)
					if control.kind == panelOverviewSession {
						screen.ScrollIntoView("id:overview-copy-id")
						overviewHeadingActionFits(t, screen.FindMounted("id:overview-copy-id"), viewport)
						if len(screen.QueryMounted("id:overview-content >> text:"+s.ID)) != 1 {
							t.Error("expanding the session lost its full ID")
						}
					}
					screen.ScrollIntoView(selector)
					screen.Press(selector)
					onNativeUI(t, screen, a, func() {
						if a.panelOpen(s, control.kind, false) {
							t.Errorf("pointer did not collapse %s", control.id)
						}
					})
				}
				if scale == 2 && width == 260 {
					selector := "id:overview-content >> text:" + apptext.T("资源与用量")
					screen.ScrollIntoView(selector)
					screen.Hover(selector)
					screen.Advance(600 * time.Millisecond)
					screen.WaitUntil(5*time.Second, func() bool {
						return len(screen.Query("text:"+apptext.T("资源与用量"))) == 2
					})
					screen.Hover("id:content")
				}
				screen.ScrollIntoView("id:overview-session-toggle")
				shot(screen, fmt.Sprintf("ui-audit/overview-headings-font%g-width%g", scale, width))
			})
		}
	}
}

func overviewHeadingActionFits(t *testing.T, control *nsgotest.View, viewport core.Bounds) {
	t.Helper()
	bounds := control.Bounds()
	if bounds.Size.Width <= 0 || bounds.Size.Height <= 0 || bounds.Origin.X < viewport.Origin.X-1 ||
		bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 ||
		bounds.Origin.Y < viewport.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
		t.Errorf("overview action escapes its scroll viewport: label=%q control=%v viewport=%v", control.Props.Label, bounds, viewport)
	}
	var check func(*nsgotest.View)
	check = func(node *nsgotest.View) {
		if len(node.Children) == 0 && node.Text != "" {
			text := node.Bounds()
			if text.Size.Width <= 0 || text.Origin.X < bounds.Origin.X-1 || text.Origin.Y < bounds.Origin.Y-1 ||
				text.Origin.X+text.Size.Width > bounds.Origin.X+bounds.Size.Width+1 ||
				text.Origin.Y+text.Size.Height > bounds.Origin.Y+bounds.Size.Height+1 {
				t.Errorf("overview action clips its label: label=%q text=%q control=%v textBounds=%v", control.Props.Label, node.Text, bounds, text)
			}
		}
		for _, child := range node.Children {
			check(child)
		}
	}
	check(control)
}
