//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestFilePreviewHeaderFitsNarrowPane(t *testing.T) {
	for _, lang := range []string{"zh-CN", "en-US", "fr-FR", "ru-RU"} {
		for _, width := range []int{360, 480, 960} {
			for _, failed := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s/%d/error=%t", lang, width, failed), func(t *testing.T) {
					previousLang := apptext.CurrentLanguage()
					apptext.SetLanguage(lang)
					t.Cleanup(func() { apptext.SetLanguage(previousLang) })
					name := strings.Repeat("long-file-name-", 12) + ".md"
					preview := &filePreview{path: filepath.Join(t.TempDir(), name), kind: previewMarkdown, text: "Preview body"}
					if failed {
						preview.err = "Preview failed"
					}
					screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
						built := &app{cx: cx, langRev: core.NewSignal(cx, 0), preview: core.NewSignal(cx, preview)}
						return built.previewPane()
					}, nsgotest.Size(core.Points(width), 600))
					screen.Settle()
					title := screen.Find("id:pane-header-title").Bounds()
					header := screen.Find("id:pane-header").Bounds()
					if title.Size.Height > 24 || title.Size.Width <= 0 {
						t.Errorf("long filename must remain a visible single line: %v", title)
					}
					selectors := []string{"id:preview-edit-text", "id:preview-open-native", "id:file-preview-close"}
					if failed {
						selectors = append(selectors, "id:preview-retry")
					}
					var actions []core.Bounds
					for _, selector := range selectors {
						bounds := screen.Find(selector).Bounds()
						if bounds.Origin.X < 0 || bounds.Origin.X+bounds.Size.Width > core.Points(width)-16+1 || bounds.Size.Width <= 0 {
							t.Errorf("%s escapes the pane's right inset: %v, width=%d", selector, bounds, width)
						}
						if bounds.Origin.Y < header.Origin.Y || bounds.Origin.Y+bounds.Size.Height > header.Origin.Y+header.Size.Height {
							t.Errorf("%s escapes the header vertically: header=%v action=%v", selector, header, bounds)
						}
						if paneControlsOverlap(title, bounds) {
							t.Errorf("%s overlaps the filename: title=%v action=%v", selector, title, bounds)
						}
						for _, previous := range actions {
							if paneControlsOverlap(previous, bounds) {
								t.Errorf("header actions overlap: %v and %v", previous, bounds)
							}
						}
						actions = append(actions, bounds)
					}
					bodyText := preview.text
					if failed {
						bodyText = preview.err
					}
					if body := screen.Find("text:" + bodyText).Bounds(); body.Origin.Y < header.Origin.Y+header.Size.Height {
						t.Errorf("preview content overlaps the header: header=%v body=%v", header, body)
					}
					if lang == "fr-FR" && width == 360 && failed {
						shot(screen, "ui-audit/file-preview-header-narrow")
					}
				})
			}
		}
	}
}

func paneControlsOverlap(a, b core.Bounds) bool {
	return a.Origin.X < b.Origin.X+b.Size.Width && b.Origin.X < a.Origin.X+a.Size.Width &&
		a.Origin.Y < b.Origin.Y+b.Size.Height && b.Origin.Y < a.Origin.Y+a.Size.Height
}
