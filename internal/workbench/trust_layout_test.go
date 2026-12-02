//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

func TestTrustNoticeKeepsScaledMessageAndActionReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, panels := range []bool{false, true} {
			for _, column := range []int{chatWidthPctMin, chatWidthPctMax} {
				t.Run(fmt.Sprintf("font%g/panels=%t/column%d", scale, panels, column), func(t *testing.T) {
					a, screen := welcomeLayoutFixture(t, scale, true, panels)
					onNativeUI(t, screen, a, func() { a.chatWidthPctSig.Set(column) })
					screen.ScrollIntoView("id:welcome-primary")
					screen.Press("id:welcome-primary")
					screen.WaitFor("id:trust-bar", 5*time.Second)
					for _, height := range []core.Points{640, 520} {
						t.Run(fmt.Sprintf("height%g", height), func(t *testing.T) {
							screen.Resize(960, height)
							screen.ScrollIntoView("id:trust-bar")
							notice := screen.Find("id:trust-bar")
							viewport := screen.Find("id:chat-start").Bounds()
							welcomeActionFits(t, notice, viewport)
							welcomeActionFits(t, screen.Find("id:trust-project"), viewport)
							message := screen.Find("id:trust-message")
							if message.Text != apptext.T("这个项目还没有被信任，pi 会在里面读写文件。") {
								t.Errorf("the trust notice lost its explanation: %q", message.Text)
							}
							text, button, bar := message.Bounds(), screen.Find("id:trust-project").Bounds(), notice.Bounds()
							if 2*text.Size.Width+2*viewkit.PanelInset+1 < bar.Size.Width {
								t.Errorf("trust action squeezes the explanation below half the notice width: text=%v action=%v notice=%v", text, button, bar)
							}
							if text.Origin.Y < button.Origin.Y+button.Size.Height-1 && button.Origin.Y < text.Origin.Y+text.Size.Height-1 &&
								text.Origin.X+text.Size.Width > button.Origin.X+1 {
								t.Errorf("trust explanation overlaps the action: text=%v action=%v", text, button)
							}
							if gap := screen.Find("id:composer-card").Bounds().Origin.Y - bar.Origin.Y - bar.Size.Height; gap < 6 {
								t.Errorf("trust notice touches the composer: gap=%v", gap)
							}
							if scale == 2 && panels && column == chatWidthPctMin {
								shot(screen, fmt.Sprintf("ui-audit/trust-notice-large-height-%g", height))
							} else if scale == 1 && !panels && column == chatWidthPctMax && height == 640 {
								shot(screen, "ui-audit/trust-notice-normal")
							}
						})
					}
					const input = "id:composer"
					const draft = "Brouillon à préserver"
					screen.ScrollIntoView(input)
					screen.Type(input, draft)
					beforeID := screen.Find(input).ID
					screen.ScrollIntoView("id:trust-project")
					if panels {
						screen.Focus("id:trust-project")
						if !screen.Find("id:trust-project").Focused {
							t.Fatal("trust action did not receive keyboard focus")
						}
						screen.Key("return")
					} else {
						screen.Press("id:trust-project")
					}
					screen.WaitForGone("id:trust-bar", 5*time.Second)
					screen.ScrollIntoView(input)
					if got := screen.Find(input); got.ID != beforeID || got.Text != draft {
						t.Errorf("trusting the project changed the composer: before=%v after=%v text=%q", beforeID, got.ID, got.Text)
					}
					onNativeUI(t, screen, a, func() {
						s := a.active()
						if s == nil || !a.projectTrusted(a.workspaceFor(s.Target, s.WS)) || len(s.turns.GetUntracked()) != 0 {
							t.Error("trust action must only trust the active project without sending a message")
							return
						}
						a.untrustProject(a.workspaceFor(s.Target, s.WS))
					})
					screen.WaitFor("id:trust-bar", 5*time.Second)
					screen.ScrollIntoView(input)
					if got := screen.Find(input); got.ID != beforeID || got.Text != draft {
						t.Errorf("revoking project trust changed the composer: before=%v after=%v text=%q", beforeID, got.ID, got.Text)
					}
					screen.Focus(input)
					screen.Key("mod+end")
					screen.Type(input, " suite")
					if got := screen.Find(input); got.ID != beforeID || got.Text != draft+" suite" || !got.Focused {
						t.Errorf("continued typing lost the trust notice's draft: before=%v after=%v focused=%t text=%q", beforeID, got.ID, got.Focused, got.Text)
					}
				})
			}
		}
	}
}
