//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestTrustDialogKeepsPendingProjectAndScaledActions(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, height := range []core.Points{640, 520} {
			t.Run(fmt.Sprintf("font%g/height%g", scale, height), func(t *testing.T) {
				a, screen := welcomeLayoutFixture(t, scale, true, true)
				screen.Resize(960, height)
				screen.ScrollIntoView("id:welcome-primary")
				screen.Press("id:welcome-primary")
				const input = "id:composer"
				const draft = "Brouillon sans autorisation"
				screen.ScrollIntoView(input)
				screen.Type(input, draft)
				beforeID := screen.Find(input).ID
				var first *workspace
				other := &workspace{Path: t.TempDir(), Target: localTarget, Name: strings.Repeat("Autre projet avec un nom très long ", 5)}
				cancelledRuns, continuedRuns := 0, 0
				onNativeUI(t, screen, a, func() {
					s := a.active()
					first = a.workspaceFor(s.Target, s.WS)
					a.askTrust(first, func() { cancelledRuns++ })
				})
				screen.WaitFor("id:trust-dialog", 5*time.Second)
				check := func(ws *workspace) {
					t.Helper()
					dialog := screen.Find("id:trust-dialog")
					panel, window := dialog.Bounds(), screen.Find("id:shell").Bounds()
					if panel.Size.Width <= 0 || panel.Size.Height <= 0 || panel.Origin.X < window.Origin.X-1 || panel.Origin.Y < window.Origin.Y-1 ||
						panel.Origin.X+panel.Size.Width > window.Origin.X+window.Size.Width+1 || panel.Origin.Y+panel.Size.Height > window.Origin.Y+window.Size.Height+1 {
						t.Errorf("trust dialog escapes its window: dialog=%v window=%v", panel, window)
					}
					want := apptext.T("pi 会在%s里读写文件、运行命令。只信任你了解的文件夹。", "「"+ws.label()+"」")
					var texts []string
					found := false
					var visit func(*nsgotest.View)
					visit = func(v *nsgotest.View) {
						if v.Text != "" {
							texts = append(texts, v.Text)
							found = found || v.Text == want
						}
						for _, child := range v.Children {
							visit(child)
						}
					}
					visit(dialog)
					if !found {
						t.Errorf("trust dialog names the wrong project: want=%q text=%q", want, texts)
					}
					body := screen.Find("id:trust-dialog-body")
					if body.Bounds().Size.Height < core.Points(scale)*viewkit.PanelLineHeight {
						t.Errorf("trust explanation has less than one readable line: body=%v scale=%g", body.Bounds(), scale)
					}
					description := screen.Find("id:trust-dialog-description").Bounds()
					viewport := screen.Find("id:trust-dialog-body").Bounds()
					if description.Origin.X < viewport.Origin.X-1 || description.Origin.X+description.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 ||
						description.Origin.Y < viewport.Origin.Y-1 || description.Origin.Y > viewport.Origin.Y+1 {
						t.Errorf("trust explanation cannot be read from its start: text=%v viewport=%v", description, viewport)
					}
					screen.ScrollIntoView("id:trust-dialog-help")
					welcomeActionFits(t, screen.Find("id:trust-dialog-help"), viewport)
					if body.Content.Height > viewport.Size.Height+1 && screen.Find("id:trust-dialog-description").Bounds().Origin.Y >= description.Origin.Y-1 {
						t.Error("the long trust explanation did not scroll to its final guidance")
					}
					for _, selector := range []string{"id:trust-cancel", "id:trust-ok"} {
						welcomeActionFits(t, screen.Find(selector), panel)
					}
				}
				check(first)
				if scale == 2 {
					screen.Key("escape")
				} else {
					screen.Press("id:trust-cancel")
				}
				screen.WaitForGone("id:trust-dialog", 5*time.Second)
				onNativeUI(t, screen, a, func() {
					if cancelledRuns != 0 || a.projectTrusted(first) || len(a.active().turns.GetUntracked()) != 0 {
						t.Error("cancelling project trust changed permission or ran the pending action")
					}
					a.askTrust(other, func() { continuedRuns++ })
				})
				screen.WaitFor("id:trust-dialog", 5*time.Second)
				check(other)
				if scale == 2 {
					shot(screen, fmt.Sprintf("ui-audit/trust-dialog-large-height-%g", height))
				} else if height == 640 {
					shot(screen, "ui-audit/trust-dialog-normal")
				}
				screen.Focus("id:trust-ok")
				if !screen.Find("id:trust-ok").Focused {
					t.Fatal("trust confirmation did not receive keyboard focus")
				}
				screen.Key("return")
				screen.WaitForGone("id:trust-dialog", 5*time.Second)
				onNativeUI(t, screen, a, func() {
					if cancelledRuns != 0 || continuedRuns != 1 || !a.projectTrusted(other) || a.projectTrusted(first) || a.trustWS != nil || a.trustThen != nil {
						t.Errorf("trust confirmation used the wrong pending project or action: cancelled=%d continued=%d", cancelledRuns, continuedRuns)
					}
					if len(a.active().turns.GetUntracked()) != 0 {
						t.Error("trust fixture unexpectedly sent a message")
					}
				})
				screen.ScrollIntoView(input)
				if got := screen.Find(input); got.ID != beforeID || got.Text != draft {
					t.Errorf("trust dialog changed the composer: before=%v after=%v text=%q", beforeID, got.ID, got.Text)
				}
			})
		}
	}
}
