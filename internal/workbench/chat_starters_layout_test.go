//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
)

func TestChatStartersKeepScaledLabelsAndDraft(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for panelIndex, panels := range []bool{false, true} {
			for columnIndex, column := range []int{chatWidthPctMin, chatWidthPctMax} {
				t.Run(fmt.Sprintf("font%g/panels=%t/column%d", scale, panels, column), func(t *testing.T) {
					a, screen := welcomeLayoutFixture(t, scale, true, panels)
					onNativeUI(t, screen, a, func() { a.chatWidthPctSig.Set(column) })
					screen.ScrollIntoView("id:welcome-primary")
					screen.Press("id:welcome-primary")
					screen.WaitFor("id:chat-starter-prompts", 5*time.Second)
					choices := []struct{ id, prompt string }{
						{"overview", apptext.T("先看看当前目录里有什么，用一句话概括它是做什么的。")},
						{"tests", apptext.T("找到这个项目的测试命令，跑一遍，把失败项列出来。")},
						{"explain", apptext.T("挑这个项目里最关键的一个文件，解释它的结构。")},
						{"fix", apptext.T("看看最近的改动，指出最可能出问题的地方并修掉。")},
					}
					for _, height := range []core.Points{640, 520} {
						t.Run(fmt.Sprintf("height%g", height), func(t *testing.T) {
							screen.Resize(960, height)
							for _, choice := range choices {
								selector := "id:chat-starter-" + choice.id
								screen.ScrollIntoView(selector)
								button := screen.Find(selector)
								welcomeActionFits(t, button, screen.Find("id:chat-start").Bounds())
								bounds := button.Bounds()
								column := screen.Find("id:chat-starter-prompts").Bounds()
								if bounds.Origin.X < column.Origin.X-1 || bounds.Origin.X+bounds.Size.Width > column.Origin.X+column.Size.Width+1 {
									t.Errorf("starter %s escapes its configured column: button=%v column=%v", choice.id, bounds, column)
								}
							}
							if scale == 1 && !panels && column == chatWidthPctMax && height == 640 {
								screen.ScrollIntoView("id:chat-starter-overview")
								shot(screen, "ui-audit/chat-starters-normal")
							}
							if scale == 2 && panels && column == chatWidthPctMin {
								for _, position := range []string{"overview", "fix"} {
									screen.ScrollIntoView("id:chat-starter-" + position)
									shot(screen, fmt.Sprintf("ui-audit/chat-starters-%s-height-%g", position, height))
								}
							}
						})
					}
					const input = "id:composer"
					before := screen.QueryMounted(input)
					if len(before) != 1 {
						t.Fatalf("composer count = %d, want one", len(before))
					}
					choice := choices[panelIndex*2+columnIndex]
					selector := "id:chat-starter-" + choice.id
					screen.ScrollIntoView(selector)
					screen.Focus(selector)
					screen.Key("return")
					screen.WaitUntil(5*time.Second, func() bool { return screen.Find(input).Text == choice.prompt })
					screen.WaitForGone("id:chat-starter-overview", 5*time.Second)
					after := screen.Find(input)
					if after.ID != before[0].ID || !after.Focused {
						t.Errorf("choosing %s replaced or unfocused the composer: before=%v after=%v focused=%t", choice.id, before[0].ID, after.ID, after.Focused)
					}
					onNativeUI(t, screen, a, func() {
						if s := a.active(); s == nil || s.draft.GetUntracked() != choice.prompt || len(s.turns.GetUntracked()) != 0 {
							t.Error("choosing a starter must only fill the active draft")
						}
					})
					screen.Clear(input)
					screen.WaitFor("id:chat-starter-overview", 5*time.Second)
					screen.Type(input, "Brouillon personnel")
					screen.WaitForGone("id:chat-starter-overview", 5*time.Second)
					if got := screen.Find(input); got.ID != before[0].ID || got.Text != "Brouillon personnel" || !got.Focused {
						t.Errorf("editing a custom draft changed the composer: id=%v text=%q focused=%t", got.ID, got.Text, got.Focused)
					}
				})
			}
		}
	}
}
