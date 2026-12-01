//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestComposerFitsShortPane(t *testing.T) {
	for _, scale := range []float32{1, 2} {
		for _, width := range []core.Points{420, 720} {
			for _, height := range []core.Points{220, 320} {
				for _, images := range []int{0, 8} {
					t.Run(fmt.Sprintf("%gx/%gx%g/images=%d", scale, width, height, images), func(t *testing.T) {
						home, project := t.TempDir(), t.TempDir()
						t.Setenv("PIDECK_V2_HOME", home)
						fakeProviders(t)
						t.Setenv("PIDECK_V2_LANG", "fr-FR")
						raw, err := json.Marshal(config{Version: configVersion, Theme: "light", ScanPi: false, AutoModelCatalog: false,
							Workspaces: []workspaceCfg{{Path: project, Name: strings.Repeat("Long project name ", 6), Expanded: true}}})
						if err != nil {
							t.Fatal(err)
						}
						if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
							t.Fatal(err)
						}
						var built *app
						var sess *session
						var paneHeight *core.Signal[core.Points]
						draft := strings.Repeat("A long draft must remain editable inside the available chat pane.\n", 20)
						image := queueTestPNG(t)
						t.Cleanup(closeAllPi)
						t.Cleanup(configWrites.Wait)
						t.Cleanup(sessionDraftWrites.Wait)
						screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
							built = newApp(cx)
							ws := built.workspaces.GetUntracked()[0]
							sess = built.blankSession("short-pane", ws, "Short chat pane")
							sess.agentClosed = true
							sess.loaded.Set(true)
							sess.readySig.Set(true)
							sess.model.Set(modelInfo{Provider: "fixture", ID: "fixture-model", Name: strings.Repeat("Long model name ", 6)})
							sess.levels.Set([]string{"off", "low", "medium", "high"})
							sess.turns.Set([]turn{{ID: "short-pane-turn", Prompt: "Keep this message readable", Final: "The reply above the composer stays visible.", Status: chat.Completed}})
							sess.draft.Set(draft)
							if images > 0 {
								var attached []remotewire.Image
								for i := 0; i < images; i++ {
									attached = append(attached, remotewire.Image{Name: fmt.Sprintf("image-%d.png", i), MimeType: "image/png", Data: image})
								}
								sess.images.Set(attached)
							}
							built.byID[sess.ID] = sess
							built.all = append(built.all, sess)
							built.activeID.Set(sess.ID)
							paneHeight = core.NewSignal(cx, height)
							return core.View{Style: ui.FillRest, Children: []core.Node{core.View{TestID: "short-chat-pane",
								Style:     core.Style{Width: core.Pt(width), FlexShrink: 0},
								StyleFunc: func() core.Style { return core.Style{Height: core.Pt(paneHeight.Get())} },
								Children:  []core.Node{built.chatPane()}}}}
						}, nsgotest.Size(960, 640), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale}))
						t.Cleanup(built.closeDiag)
						pane := screen.Find("id:short-chat-pane").Bounds()
						card := screen.Find("id:composer-card").Bounds()
						footer := screen.Find("id:composer-footer").Bounds()
						if card.Origin.Y < pane.Origin.Y+20 || footer.Origin.Y+footer.Size.Height > pane.Origin.Y+pane.Size.Height {
							t.Fatalf("composer leaves no readable transcript or escapes pane: card=%v footer=%v pane=%v", card, footer, pane)
						}
						input := screen.Find("id:composer")
						field, fieldViewport := input.Bounds(), input.Parent.Bounds()
						if field.Origin.Y < card.Origin.Y || field.Origin.Y < fieldViewport.Origin.Y || field.Origin.Y+field.Size.Height > fieldViewport.Origin.Y+fieldViewport.Size.Height+1 {
							t.Errorf("editing field is clipped: input=%v viewport=%v card=%v", field, fieldViewport, card)
						}
						if input.Text != draft || input.Input.Content.Size.Height+1 < built.composerLine()*core.Points(scale) {
							t.Fatalf("draft has no readable editing line: content=%v text=%q", input.Input.Content, input.Text)
						}
						controls := []string{"id:composer-add", "id:composer-send", "id:composer-model-controls", "id:composer-tools"}
						for i, selector := range controls {
							b := screen.Find(selector).Bounds()
							if paneControlsOverlap(field, b) {
								t.Errorf("%s covers the editing field: control=%v input=%v", selector, b, field)
							}
							if b.Size.Width <= 0 || b.Size.Height <= 0 || b.Origin.X < card.Origin.X || b.Origin.Y < card.Origin.Y ||
								b.Origin.X+b.Size.Width > card.Origin.X+card.Size.Width+1 || b.Origin.Y+b.Size.Height > card.Origin.Y+card.Size.Height+1 {
								t.Errorf("%s escapes composer: control=%v card=%v", selector, b, card)
							}
							for _, previous := range controls[:i] {
								if paneControlsOverlap(b, screen.Find(previous).Bounds()) {
									t.Errorf("%s overlaps %s", selector, previous)
								}
							}
						}
						modelBounds := screen.Find("id:composer-model-controls").Bounds()
						for _, selector := range []string{"id:model-picker", "id:effort-picker"} {
							b := screen.Find(selector).Bounds()
							if b.Origin.X < modelBounds.Origin.X-1 || b.Origin.X+b.Size.Width > modelBounds.Origin.X+modelBounds.Size.Width+1 {
								t.Errorf("%s escapes its model row: control=%v row=%v", selector, b, modelBounds)
							}
						}
						for _, selector := range []string{"id:model-picker", "id:composer-send"} {
							control := screen.Find(selector)
							bounds := control.Bounds()
							var checkText func(*nsgotest.View)
							checkText = func(node *nsgotest.View) {
								if len(node.Children) == 0 && node.Text != "" {
									text := node.Bounds()
									if text.Origin.X < bounds.Origin.X-1 || text.Origin.Y < bounds.Origin.Y-1 || text.Origin.X+text.Size.Width > bounds.Origin.X+bounds.Size.Width+1 || text.Origin.Y+text.Size.Height > bounds.Origin.Y+bounds.Size.Height+1 {
										t.Errorf("%s clips its label: control=%v text=%v", selector, bounds, text)
									}
								}
								for _, child := range node.Children {
									checkText(child)
								}
							}
							checkText(control)
						}
						name := screen.Find("id:model-picker-name").Bounds()
						if name.Size.Width < 24 {
							t.Errorf("long model name is unreadable: %v", name)
						}
						if images > 0 {
							b := screen.Find("id:composer-attachments").Bounds()
							if b.Size.Height < 20 || b.Origin.Y < card.Origin.Y || b.Origin.Y+b.Size.Height > input.Bounds().Origin.Y+1 {
								t.Errorf("attachment strip is unreachable: %v input=%v card=%v", b, input.Bounds(), card)
							}
						}
						if scale == 2 && width == 420 && height == 220 && images > 0 {
							shot(screen, "ui-audit/composer-short-pane-before-resize")
						}
						screen.Focus("id:composer")
						if !screen.Find("id:composer").Focused {
							t.Fatalf("visible editing field could not receive focus: input=%v card=%v", field, card)
						}
						id := input.ID
						onNativeUI(t, screen, built, func() { paneHeight.Set(height + 40) })
						if current := screen.Find("id:composer"); current.ID != id || current.Text != draft || !current.Focused {
							t.Fatalf("changing available pane height replaced or blurred the draft: before=%d after=%d focused=%v textEqual=%v input=%v", id, current.ID, current.Focused, current.Text == draft, current.Bounds())
						}
						onNativeUI(t, screen, built, func() { paneHeight.Set(height) })
						if current := screen.Find("id:composer"); current.ID != id || current.Text != draft || !current.Focused {
							t.Fatalf("shrinking the pane replaced or blurred the draft: before=%d after=%d focused=%v", id, current.ID, current.Focused)
						}
						if scale == 2 && width == 420 && height == 220 && images > 0 {
							shot(screen, "ui-audit/composer-short-pane")
						}
					})
				}
			}
		}
	}
}
