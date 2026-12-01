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

func TestGitRemainingDialogsFitShortWindow(t *testing.T) {
	areas := []struct {
		name, dialog, scroll, close string
		render                      func(*app) core.Node
		states                      []string
	}{
		{"stash", "git-stash-dialog", "git-stash-list", "git-stash-close", (*app).gitStashDialog, []string{"empty", "full", "loading", "error"}},
		{"tags", "git-tags", "git-tags-list", "git-tag-close", (*app).gitTagsDialog, []string{"empty", "full"}},
		{"unpushed", "git-unpushed", "git-unpushed-list", "git-unpushed-close", (*app).gitUnpushedDialog, []string{"empty", "full", "loading", "error"}},
	}
	for _, area := range areas {
		t.Run(area.name, func(t *testing.T) {
			for _, lang := range []string{"fr-FR", "ru-RU"} {
				for _, scale := range []float32{1, 2} {
					for _, size := range []core.Size{{Width: 960, Height: 640}, {Width: 760, Height: 520}} {
						for _, state := range area.states {
							t.Run(fmt.Sprintf("%s/%.0fx/%.0fx%.0f/%s", lang, scale, size.Width, size.Height, state), func(t *testing.T) {
								previousLang := apptext.CurrentLanguage()
								apptext.SetLanguage(lang)
								t.Cleanup(func() { apptext.SetLanguage(previousLang) })
								message := ""
								if state == "error" {
									message = strings.Repeat("Git operation failed with details.\n", 25) + "End of the Git error."
								}
								var tags []string
								var stashes []gitStashEntry
								var commits []gitCommit
								if state == "full" {
									for i := range 12 {
										tags = append(tags, fmt.Sprintf("v%d-%s", i, strings.Repeat("long-tag-", 14)))
										stashes = append(stashes, gitStashEntry{Ref: fmt.Sprintf("stash@{%d}", i), Subject: fmt.Sprintf("Stash %d %s", i, strings.Repeat("long subject ", 12))})
										commits = append(commits, gitCommit{Short: fmt.Sprintf("a%06d", i), Subject: fmt.Sprintf("Commit %d %s", i, strings.Repeat("long subject ", 12)), Author: fmt.Sprintf("Author %d %s", i, strings.Repeat("Long author name ", 12))})
									}
								}
								var a *app
								screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
									cx.SetTheme(viewkit.Theme())
									a = &app{cx: cx, langRev: core.NewSignal(cx, 0),
										git:          &gitRepo{cx: cx, state: core.NewSignalFunc(cx, gitState{Tags: tags}, nil), busy: core.NewSignal(cx, ""), stash: core.NewSignal(cx, &gitStashRequest{})},
										gitStashOpen: core.NewSignal(cx, true), gitStashBusy: core.NewSignal(cx, state == "loading"), gitStashErr: core.NewSignal(cx, message), gitStashList: core.NewSignalFunc(cx, stashes, nil),
										gitTagsOpen: core.NewSignal(cx, true), gitTagText: core.NewSignal(cx, ""),
										gitUnpushedOpen: core.NewSignal(cx, true), gitUnpushedBusy: core.NewSignal(cx, state == "loading"), gitUnpushedErr: core.NewSignal(cx, message), gitUnpushedRev: core.NewSignal(cx, 0), gitUnpushed: commits}
									return core.View{Style: ui.FillRest, Children: []core.Node{area.render(a)}}
								}, nsgotest.Size(size.Width, size.Height), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: lang}))
								frame := dialogInside(t, screen, "id:"+area.dialog, size.Width, size.Height)
								if frame.Size.Height > size.Height-40+1 {
									t.Fatalf("%s ignores its window inset: dialog=%v window=%v", area.name, frame, size)
								}
								if area.name == "tags" {
									screen.Type("id:git-tag-name", "partial-tag")
									before := screen.Find("id:git-tag-name").ID
									onNativeUI(t, screen, a, func() { a.git.state.Set(gitState{Branch: "refreshed", Tags: tags}) })
									input := screen.Find("id:git-tag-name")
									if input.ID != before || input.Text != "partial-tag" || !input.Focused || input.Input.Content.Size.Height+1 < viewkit.PanelLineHeight*core.Points(scale) {
										t.Fatalf("tag refresh lost a readable focused draft: id=%v text=%q content=%v", input.ID, input.Text, input.Input.Content)
									}
									field := dialogInside(t, screen, "id:git-tag-name", size.Width, size.Height)
									create := dialogInside(t, screen, "id:git-tag-create", size.Width, size.Height)
									if paneControlsOverlap(field, create) || field.Size.Width <= 0 {
										t.Fatalf("tag name and create button overlap: field=%v button=%v", field, create)
									}
								}
								footer := dialogInside(t, screen, "id:"+area.close, size.Width, size.Height)
								if area.name == "stash" {
									dialogInside(t, screen, "id:git-stash-push", size.Width, size.Height)
								}
								list := screen.Find("id:" + area.scroll)
								viewport := list.Bounds()
								if viewport.Size.Height <= 0 || viewport.Origin.Y+viewport.Size.Height > footer.Origin.Y+1 {
									t.Fatalf("%s body is empty or overlaps its footer: viewport=%v footer=%v", area.name, viewport, footer)
								}
								if state == "full" || state == "error" {
									if nsgotest.Target() == "windows" {
										screen.DragAt("id:"+area.scroll, core.Point{X: viewport.Size.Width - 6, Y: 6}, core.Point{Y: viewport.Size.Height - 12})
									} else {
										screen.Scroll("id:"+area.scroll, list.Content.Height)
									}
								}
								if state == "error" {
									text := screen.Find("text:End of the Git error.").Bounds()
									if text.Size.Height+1 < core.Points(strings.Count(message, "\n")+1)*viewkit.PanelMicroSize*core.Points(scale) || text.Origin.Y+text.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
										t.Fatalf("%s truncates the Git error or prevents reading its end: text=%v viewport=%v", area.name, text, viewport)
									}
								}
								if state == "full" {
									var row *nsgotest.View
									switch area.name {
									case "stash":
										row = screen.Find("id:git-stash-row-11")
										var controls []core.Bounds
										for _, action := range []string{"pop", "apply", "drop"} {
											control := screen.Find("id:git-stash-" + action + "-11").Bounds()
											if control.Origin.Y < viewport.Origin.Y-1 || control.Origin.Y+control.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || control.Origin.X+control.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
												t.Fatalf("stash %s is clipped: control=%v viewport=%v", action, control, viewport)
											}
											for _, other := range controls {
												if paneControlsOverlap(control, other) {
													t.Fatalf("stash actions overlap: %v and %v", control, other)
												}
											}
											controls = append(controls, control)
										}
									case "tags":
										row = screen.Find("id:git-tag-row-11")
									case "unpushed":
										row = screen.Find(`id:git-unpushed-row >> text:"a000011"`).Parent
										subject := screen.Find(fmt.Sprintf("id:git-unpushed-row >> text:%q", commits[11].Subject)).Bounds()
										author := screen.Find(fmt.Sprintf("id:git-unpushed-row >> text:%q", commits[11].Author)).Bounds()
										if subject.Size.Width <= 0 || author.Size.Width <= 0 || author.Size.Width > viewport.Size.Width/2 || paneControlsOverlap(subject, author) {
											t.Fatalf("a long author hides the commit subject: subject=%v author=%v viewport=%v", subject, author, viewport)
										}
									}
									bounds := row.Bounds()
									if bounds.Origin.Y < viewport.Origin.Y-1 || bounds.Origin.Y+bounds.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
										t.Fatalf("last %s row is outside its inset viewport: row=%v viewport=%v", area.name, bounds, viewport)
									}
								}
								if got := screen.Find("id:" + area.close).Bounds(); got != footer {
									t.Fatalf("%s scrolling moved its footer: before=%v after=%v", area.name, footer, got)
								}
								if lang == "fr-FR" && scale == 2 && size.Width == 960 && state == "full" {
									shot(screen, "ui-audit/git-"+area.name+"-large-font")
								}
							})
						}
					}
				}
			}
		})
	}
}
