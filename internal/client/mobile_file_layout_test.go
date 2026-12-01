package client

import (
	"fmt"
	"strings"
	"testing"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestMobileFileFitsShortWindow(t *testing.T) {
	for _, lang := range []string{"fr-FR", "ru-RU"} {
		for _, scale := range []float32{1, 2} {
			for _, size := range []core.Size{{Width: 320, Height: 568}, {Width: 568, Height: 320}} {
				for _, editing := range []bool{false, true} {
					t.Run(fmt.Sprintf("%s/%gx/%gx%g/edit=%t", lang, scale, size.Width, size.Height, editing), func(t *testing.T) {
						t.Setenv("PIDECK_V2_HOME", t.TempDir())
						t.Setenv("PIDECK_V2_LANG", lang)
						var touch bool
						screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
							cx.SetTheme(viewkit.Theme())
							touch = ui.Touch(cx)
							a := newMobileApp(cx)
							a.fileTitle.Set("README.md")
							a.fileText.Set(strings.Repeat("A file line that remains readable.\n", 80))
							a.fileEdit.text.Set(a.fileText.GetUntracked())
							a.fileEdit.writable.Set(true)
							a.fileEdit.revision.Set("revision")
							a.fileEdit.open.Set(editing)
							a.fileOpen.Set(true)
							return a.fileSheet()
						}, nsgotest.Size(size.Width, size.Height), nsgotest.Environment(core.Environment{
							Idiom: core.IdiomPhone, FontScale: scale, ReduceMotion: true, Locale: lang,
						}))
						ids := []string{"mobile-file-edit", "mobile-file-close"}
						if editing {
							ids = []string{"mobile-file-save", "mobile-file-discard", "mobile-file-editor"}
						}
						for _, id := range ids {
							control := screen.QueryMounted("id:" + id)[0]
							b := control.WindowFrame()
							if b.Size.Width <= 0 || b.Size.Height <= 0 || b.Origin.X < -0.5 || b.Origin.Y < -0.5 ||
								b.Origin.X+b.Size.Width > size.Width+0.5 || b.Origin.Y+b.Size.Height > size.Height+0.5 {
								t.Errorf("%s escapes the file window: control=%v window=%v", id, b, size)
							}
							if id == "mobile-file-editor" {
								if control.Input.Content.Size.Height < viewkit.PanelLineHeight*core.Points(scale)-0.5 {
									t.Errorf("file editor clips its scaled text line: content=%v scale=%v", control.Input.Content, scale)
								}
								if p := control.Parent.WindowFrame(); b.Origin.Y < p.Origin.Y-0.5 || b.Origin.Y+b.Size.Height > p.Origin.Y+p.Size.Height+0.5 {
									t.Errorf("file editor escapes its content viewport: input=%v parent=%v", b, p)
								}
							} else {
								if touch && b.Size.Height < viewkit.TouchTargetSize-0.5 {
									t.Errorf("%s is too small for touch: %v", id, b)
								}
								var checkText func(*nsgotest.View)
								checkText = func(v *nsgotest.View) {
									if len(v.Children) == 0 && v.Text != "" {
										r := v.WindowFrame()
										if r.Origin.X < b.Origin.X-0.5 || r.Origin.Y < b.Origin.Y-0.5 || r.Origin.X+r.Size.Width > b.Origin.X+b.Size.Width+0.5 || r.Origin.Y+r.Size.Height > b.Origin.Y+b.Size.Height+0.5 {
											t.Errorf("%s clips its action label: text=%v control=%v", id, r, b)
										}
									}
									for _, child := range v.Children {
										checkText(child)
									}
								}
								checkText(control)
							}
						}
						if !editing {
							body := screen.Find("id:mobile-file-content")
							b := body.WindowFrame()
							if b.Size.Height <= 0 || b.Origin.Y+b.Size.Height > screen.Find("id:mobile-file-edit").WindowFrame().Origin.Y+0.5 || body.Content.Height <= b.Size.Height {
								t.Errorf("file text cannot scroll independently of its actions: body=%v content=%v", b, body.Content)
							}
						}
						if editing {
							input := screen.Find("id:mobile-file-editor")
							id := input.ID
							screen.Type("id:mobile-file-editor", "continued edit")
							if got := screen.Find("id:mobile-file-editor"); got.ID != id || !got.Focused || !strings.Contains(got.Text, "continued edit") {
								t.Fatal("editing lost its native input or focus")
							}
							field := screen.Find("id:mobile-file-editor").WindowFrame()
							for _, id := range []string{"mobile-file-save", "mobile-file-discard"} {
								if action := screen.Find("id:" + id).WindowFrame(); action.Origin.Y < field.Origin.Y+field.Size.Height-0.5 {
									t.Errorf("%s overlaps the editing field: action=%v field=%v", id, action, field)
								}
							}
							if nsgotest.Target() != "" && lang == "fr-FR" && scale == 2 && size.Height == 320 {
								screen.Screenshot("ui-audit/mobile-file-editor-landscape")
							}
							screen.Press("id:mobile-file-discard")
							screen.Find("id:mobile-file-find")
						}
					})
				}
			}
		}
	}
}
