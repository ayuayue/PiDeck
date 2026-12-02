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

func TestGitConflictsFitShortWindow(t *testing.T) {
	for _, lang := range []string{"fr-FR", "ru-RU"} {
		for _, scale := range []float32{1, 2} {
			for _, size := range []core.Size{{Width: 960, Height: 640}, {Width: 760, Height: 520}} {
				for _, full := range []bool{false, true} {
					t.Run(fmt.Sprintf("%s/%.0fx/%.0fx%.0f/full=%t", lang, scale, size.Width, size.Height, full), func(t *testing.T) {
						previousLang := apptext.CurrentLanguage()
						apptext.SetLanguage(lang)
						t.Cleanup(func() { apptext.SetLanguage(previousLang) })
						var files []gitFile
						if full {
							for i := range 12 {
								files = append(files, gitFile{Path: strings.Repeat("project-directory/", 5) + fmt.Sprintf("very-long-conflicted-file-%02d.md", i), Conflicted: true})
							}
						}
						var a *app
						screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
							cx.SetTheme(viewkit.Theme())
							a = &app{cx: cx, langRev: core.NewSignal(cx, 0), gitConflictsOpen: core.NewSignal(cx, true),
								gitConflictDiffPath: core.NewSignal(cx, ""), gitConflictDiffBody: core.NewSignal(cx, ""),
								gitConflictDiffBusy: core.NewSignal(cx, false),
								git:                 &gitRepo{cx: cx, state: core.NewSignalFunc(cx, gitState{Files: files}, nil), busy: core.NewSignal(cx, "")}}
							return core.View{Style: ui.FillRest, Children: []core.Node{a.gitConflictsDialog()}}
						}, nsgotest.Size(size.Width, size.Height), nsgotest.Environment(core.Environment{
							OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, Locale: lang}))
						frame := dialogInside(t, screen, "id:git-conflicts-dialog", size.Width, size.Height)
						if frame.Size.Height > size.Height-40+1 {
							t.Fatalf("conflict dialog ignores its window inset: dialog=%v window=%v", frame, size)
						}
						closeBefore := dialogInside(t, screen, "id:git-conflicts-close", size.Width, size.Height)
						dialogInside(t, screen, "id:git-abort-merge", size.Width, size.Height)
						if !full {
							screen.Find("text:" + apptext.T("没有需要解决的冲突。"))
							return
						}
						checkRow := func(index int) {
							t.Helper()
							screen.ScrollIntoView(fmt.Sprintf("id:git-conflict-%d", index))
							viewport := screen.Find("id:git-conflicts-list").Bounds()
							name := screen.Find(fmt.Sprintf("id:git-conflict-%d >> text:%q", index, fmt.Sprintf("very-long-conflicted-file-%02d.md", index))).Bounds()
							if name.Size.Width <= 0 || name.Origin.Y < viewport.Origin.Y-1 || name.Origin.Y+name.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
								t.Fatalf("conflicted filename is not readable: name=%v viewport=%v", name, viewport)
							}
							buttons := make([]core.Bounds, 0, 3)
							for _, action := range []string{"ours", "theirs", "resolved"} {
								id := fmt.Sprintf("id:git-%s-%d", action, index)
								button := screen.Find(id).Bounds()
								if button.Origin.X < viewport.Origin.X-1 || button.Origin.X+button.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 || button.Origin.Y < viewport.Origin.Y-1 || button.Origin.Y+button.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 || paneControlsOverlap(name, button) {
									t.Fatalf("%s is clipped or overlaps its filename: button=%v name=%v viewport=%v", id, button, name, viewport)
								}
								for _, other := range buttons {
									if paneControlsOverlap(button, other) {
										t.Fatalf("conflict actions overlap: first=%v second=%v", other, button)
									}
								}
								buttons = append(buttons, button)
							}
						}
						checkRow(0)
						onNativeUI(t, screen, a, func() { a.git.busy.Set("resolve") })
						for _, action := range []string{"ours", "theirs", "resolved"} {
							if screen.Enabled("id:git-" + action + "-0") {
								t.Fatalf("%s remains enabled during a Git operation", action)
							}
						}
						onNativeUI(t, screen, a, func() { a.git.busy.Set("") })
						checkRow(len(files) - 1)
						if got := screen.Find("id:git-conflicts-close").Bounds(); got != closeBefore {
							t.Fatalf("conflict scrolling moved the footer: before=%v after=%v", closeBefore, got)
						}
						if lang == "fr-FR" && scale == 2 && size.Width == 960 {
							shot(screen, "ui-audit/git-conflicts-large-font")
						}
					})
				}
			}
		}
	}
}
