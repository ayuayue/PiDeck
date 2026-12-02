//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestOverviewSessionKeepsScaledDetailsAndActionsReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, width := range []core.Points{260, 316, 460} {
			t.Run(fmt.Sprintf("font%g/width%g", scale, width), func(t *testing.T) {
				a, screen := welcomeLayoutFixture(t, scale, false, true)
				screen.Press("id:welcome-chat")
				screen.WaitFor("id:overview-scroll", 5*time.Second)
				file := filepath.Join(t.TempDir(), strings.Repeat("session-longue-", 6)+".jsonl")
				model := modelInfo{ID: "verification-model", Provider: "test", Name: strings.Repeat("Modèle de vérification ", 4)}
				var s *session
				onNativeUI(t, screen, a, func() {
					s = a.active()
					s.File, s.External = file, true
					s.model.Set(model)
					s.thinking.Set("high")
					s.uiSeq.Set(s.uiSeq.Get() + 1)
					a.drawerWidth.Set(width)
				})
				screen.ScrollIntoView("id:overview-session-toggle")
				screen.Focus("id:overview-session-toggle")
				screen.Key("return")
				screen.WaitFor("id:overview-copy-id", 5*time.Second)
				viewport := screen.Find("id:overview-scroll").Bounds()
				for _, field := range []struct {
					label, value string
					controls     []string
				}{
					{"模型", model.Name, []string{"overview-fav-model"}}, {"思考", levelLabel("high"), nil},
					{"会话 ID", s.ID, []string{"overview-copy-id"}}, {"会话文件", shortPath(file, 40), []string{"overview-file-copy", "overview-file-menu"}},
				} {
					screen.ScrollIntoView("id:overview-content >> text:" + field.value + " >> nth=0")
					overviewSessionFieldFits(t, screen, apptext.T(field.label), viewport)
					for _, id := range field.controls {
						overviewHeadingActionFits(t, screen.FindMounted("id:"+id), viewport)
					}
				}
				origin := apptext.T("pi 本地会话 · 继续会写入原文件")
				screen.ScrollIntoView("id:overview-content >> text:" + origin)
				for _, node := range screen.QueryMounted("id:overview-content >> text:" + origin) {
					if node.Text == origin {
						overviewSessionRowFits(t, node.Parent, viewport)
					}
				}
				shot(screen, fmt.Sprintf("ui-audit/overview-session-font%g-width%g", scale, width))
				if scale == 2 && width == 260 {
					for _, hint := range []struct{ selector, text string }{
						{"id:overview-content >> text:" + model.Name, model.Name},
						{"id:overview-content >> text:" + s.ID, s.ID},
						{"id:overview-file-reveal-row", file},
					} {
						screen.ScrollIntoView(hint.selector)
						before := overviewSessionExactTexts(screen, hint.text)
						existing := make(map[uint64]bool)
						for _, node := range screen.Query("text:" + hint.text) {
							if node.Text == hint.text {
								existing[uint64(node.ID)] = true
							}
						}
						screen.Hover(hint.selector)
						screen.Advance(600 * time.Millisecond)
						screen.WaitUntil(5*time.Second, func() bool { return overviewSessionExactTexts(screen, hint.text) == before+1 })
						for _, node := range screen.Query("text:" + hint.text) {
							if node.Text == hint.text && !existing[uint64(node.ID)] && node.MaxLines > 0 {
								t.Errorf("full detail hint is still capped: text=%q maxLines=%d", hint.text, node.MaxLines)
							}
						}
						screen.Hover("id:content")
					}
				}
				screen.ScrollIntoView("id:overview-fav-model")
				favoriteID := screen.Find("id:overview-fav-model").ID
				var favorite bool
				onNativeUI(t, screen, a, func() { favorite = a.isFavModel(model) })
				for range 2 {
					screen.Focus("id:overview-fav-model")
					screen.Key("return")
					favorite = !favorite
					if button := screen.Find("id:overview-fav-model"); button.ID != favoriteID || !button.Focused {
						t.Errorf("toggling favorite replaced its keyboard target: before=%d after=%d focused=%t", favoriteID, button.ID, button.Focused)
					}
					onNativeUI(t, screen, a, func() {
						if a.isFavModel(model) != favorite {
							t.Errorf("keyboard did not update the model favorite to %t", favorite)
						}
					})
				}
				// The headless driver owns its clipboard; native runs leave the user's clipboard untouched.
				if nsgotest.Target() == "" {
					for _, action := range []struct{ id, value string }{{"overview-copy-id", s.ID}, {"overview-file-copy", file}} {
						selector := "id:" + action.id
						screen.ScrollIntoView(selector)
						screen.Clipboard = "before copy"
						if action.id == "overview-copy-id" {
							screen.Focus(selector)
							screen.Key("return")
						} else {
							screen.Press(selector)
						}
						if screen.Clipboard != action.value {
							t.Errorf("%s did not copy the complete value", action.id)
						}
					}
				}
				screen.ScrollIntoView("id:overview-session-toggle")
				screen.Press("id:overview-session-toggle")
				screen.WaitUntil(5*time.Second, func() bool { return len(screen.QueryMounted("id:overview-copy-id")) == 0 })
			})
		}
	}
}

func overviewSessionExactTexts(screen *nsgotest.App, text string) int {
	count := 0
	for _, node := range screen.Query("text:" + text) {
		if node.Text == text {
			count++
		}
	}
	return count
}

func overviewSessionFieldFits(t *testing.T, screen *nsgotest.App, label string, viewport core.Bounds) {
	t.Helper()
	var titles []*nsgotest.View
	for _, node := range screen.QueryMounted("id:overview-content >> text:" + label) {
		if node.Text == label {
			titles = append(titles, node)
		}
	}
	if len(titles) != 1 || titles[0].Parent == nil {
		t.Fatalf("session details lost the %q field: got %d", label, len(titles))
	}
	overviewSessionRowFits(t, titles[0].Parent, viewport)
}

func overviewSessionRowFits(t *testing.T, row *nsgotest.View, viewport core.Bounds) {
	t.Helper()
	bounds := row.Bounds()
	if bounds.Size.Width <= 0 || bounds.Origin.X < viewport.Origin.X-1 ||
		bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
		t.Errorf("session detail row escapes its scrollbar inset: row=%v viewport=%v", bounds, viewport)
	}
	var check func(*nsgotest.View)
	check = func(node *nsgotest.View) {
		if len(node.Children) == 0 && node.Text != "" {
			text := node.Bounds()
			if text.Size.Width <= 0 || text.Origin.X < bounds.Origin.X-1 || text.Origin.Y < bounds.Origin.Y-1 ||
				text.Origin.X+text.Size.Width > bounds.Origin.X+bounds.Size.Width+1 ||
				text.Origin.Y+text.Size.Height > bounds.Origin.Y+bounds.Size.Height+1 {
				t.Errorf("session detail clips its text: text=%q row=%v bounds=%v", node.Text, bounds, text)
			}
		}
		for _, child := range node.Children {
			check(child)
		}
	}
	check(row)
}
