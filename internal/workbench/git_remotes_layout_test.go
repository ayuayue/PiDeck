//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestGitRemotesFitShortWindowAndKeepDraft(t *testing.T) {
	for _, lang := range []string{"fr-FR", "ru-RU"} {
		for _, scale := range []float32{1, 2} {
			for _, size := range []core.Size{{Width: 960, Height: 640}, {Width: 760, Height: 520}} {
				for _, full := range []bool{false, true} {
					t.Run(fmt.Sprintf("%s/%.0fx/%.0fx%.0f/full=%t", lang, scale, size.Width, size.Height, full), func(t *testing.T) {
						previousLang := apptext.CurrentLanguage()
						apptext.SetLanguage(lang)
						t.Cleanup(func() { apptext.SetLanguage(previousLang) })
						var remotes []gitRemote
						if full {
							for i := range 12 {
								remotes = append(remotes, gitRemote{Name: fmt.Sprintf("origin-%02d-", i) + strings.Repeat("long-name-", 12), URL: "https://example.invalid/" + strings.Repeat("repository/", 12) + "repo.git"})
							}
						}
						var a *app
						screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
							cx.SetTheme(viewkit.Theme())
							a = &app{cx: cx, langRev: core.NewSignal(cx, 0), gitRemotesOpen: core.NewSignal(cx, true),
								gitRemoteName: core.NewSignal(cx, ""), gitRemoteURL: core.NewSignal(cx, ""),
								git: &gitRepo{cx: cx, state: core.NewSignalFunc(cx, gitState{Remotes: remotes}, nil), busy: core.NewSignal(cx, "")}}
							return core.View{Style: ui.FillRest, Children: []core.Node{a.gitRemotesDialog()}}
						}, nsgotest.Size(size.Width, size.Height), nsgotest.Environment(core.Environment{
							OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: lang}))
						frame := dialogInside(t, screen, "id:git-remotes", size.Width, size.Height)
						if frame.Size.Height > size.Height-40+1 {
							t.Fatalf("remote dialog ignores its window inset: dialog=%v window=%v", frame, size)
						}
						closeBefore := dialogInside(t, screen, "id:git-remote-close", size.Width, size.Height)
						dialogInside(t, screen, "id:git-remote-add", size.Width, size.Height)
						screen.Type("id:git-remote-name", "partial-name")
						screen.Type("id:git-remote-url", "https://example.invalid/partial.git")
						nameID, urlID := screen.Find("id:git-remote-name").ID, screen.Find("id:git-remote-url").ID
						onNativeUI(t, screen, a, func() { a.git.state.Set(gitState{Branch: "refreshed", Remotes: remotes}) })
						name, url := screen.Find("id:git-remote-name"), screen.Find("id:git-remote-url")
						if name.ID != nameID || url.ID != urlID || name.Text != "partial-name" || url.Text != "https://example.invalid/partial.git" || !url.Focused {
							t.Fatal("remote refresh replaced the inputs or lost a draft or focus")
						}
						form := screen.Find("id:git-remote-form").Bounds()
						var controls []core.Bounds
						for _, id := range []string{"git-remote-name", "git-remote-url", "git-remote-add"} {
							control := screen.Find("id:" + id)
							bounds := dialogInside(t, screen, "id:"+id, size.Width, size.Height)
							if bounds.Size.Width <= 0 || bounds.Origin.X < form.Origin.X-1 || bounds.Origin.X+bounds.Size.Width > form.Origin.X+form.Size.Width+1 {
								t.Fatalf("%s escapes the form: control=%v form=%v", id, bounds, form)
							}
							if id != "git-remote-add" && control.Input.Content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
								t.Fatalf("%s clips a scaled text line: %v", id, control.Input.Content)
							}
							for _, other := range controls {
								if paneControlsOverlap(bounds, other) {
									t.Fatalf("remote form controls overlap: first=%v second=%v", other, bounds)
								}
							}
							controls = append(controls, bounds)
						}
						onNativeUI(t, screen, a, func() { a.git.busy.Set("add") })
						if screen.Enabled("id:git-remote-add") {
							t.Fatal("remote add remains enabled during a Git operation")
						}
						onNativeUI(t, screen, a, func() { a.git.busy.Set("") })
						if full {
							last := len(remotes) - 1
							screen.ScrollIntoView(fmt.Sprintf("id:git-remote-row-%d", last))
							viewport := screen.Find("id:git-remotes-list").Bounds()
							button := screen.Find(fmt.Sprintf("id:git-remote-delete-%d", last)).Bounds()
							label := screen.Find(fmt.Sprintf("id:git-remote-row-%d >> text:%q", last, remotes[last].Name)).Bounds()
							if label.Size.Width <= 0 || label.Size.Height > viewkit.PanelLineHeight*core.Points(scale)+1 || button.Origin.X+button.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 || button.Origin.Y < viewport.Origin.Y-1 || button.Origin.Y+button.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || paneControlsOverlap(label, button) {
								t.Fatalf("the final remote or delete action is clipped: name=%v button=%v viewport=%v", label, button, viewport)
							}
						}
						if got := screen.Find("id:git-remote-close").Bounds(); got != closeBefore {
							t.Fatalf("remote scrolling moved the footer: before=%v after=%v", closeBefore, got)
						}
						if lang == "fr-FR" && scale == 2 && size.Width == 960 && full {
							shot(screen, "ui-audit/git-remotes-large-font")
						}
					})
				}
			}
		}
	}
}
