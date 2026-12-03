//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

func TestAgentSaveFailureKeepsScaledDraftAndActionsReachable(t *testing.T) {
	language := apptext.CurrentLanguage()
	t.Cleanup(func() { apptext.SetLanguage(language) })
	for _, scale := range []float32{1, 2} {
		for _, height := range []core.Points{640, 520} {
			t.Run(fmt.Sprintf("font%g/height%g", scale, height), func(t *testing.T) {
				a, screen := welcomeLayoutFixture(t, scale, false, false)
				screen.Resize(960, height)
				existing := agentPersona{ID: "preserved-agent", Name: "Agent préservé", Prompt: "Instructions déjà enregistrées."}
				if err := a.saveCustomAgents([]agentPersona{existing}); err != nil {
					t.Fatal(err)
				}
				path := a.customAgentsFile()
				original, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				const name = "Assistant de récupération"
				const description = "Conserver les instructions pendant une erreur puis réessayer."
				prompt := strings.Repeat("Vérifier les résultats et préserver les modifications.\n", 12)
				var key string
				onNativeUI(t, screen, a, a.openAgentManager)
				screen.WaitFor("id:agent-new", 5*time.Second)
				screen.Press("id:agent-new")
				onNativeUI(t, screen, a, func() {
					a.agentEditName.Set(name)
					a.agentEditDesc.Set(description)
					a.agentEditPrompt.Set(prompt)
					key = a.agentEditKey.GetUntracked()
				})
				screen.WaitFor("id:agent-form", 5*time.Second)
				inputs := map[string]uint64{}
				for _, id := range []string{"agent-field-name", "agent-field-desc", "agent-field-prompt"} {
					views := screen.QueryMounted("id:" + id)
					if len(views) != 1 {
						t.Fatalf("the agent form must mount one %s input: got %d", id, len(views))
					}
					inputs[id] = uint64(views[0].ID)
				}
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
				if err := os.Mkdir(path, 0o700); err != nil {
					t.Fatal(err)
				}
				screen.Press("id:agent-save")
				var problem string
				screen.WaitUntil(5*time.Second, func() bool {
					var finished bool
					onNativeUI(t, screen, a, func() {
						problem = a.agentManageErr.GetUntracked()
						finished = !a.agentWriting.GetUntracked() && problem != ""
					})
					return finished
				})
				if !strings.Contains(problem, filepath.Base(path)) {
					t.Errorf("the agent save did not report its filesystem failure: %q", problem)
				}
				onNativeUI(t, screen, a, func() {
					if a.agentEditKey.GetUntracked() != key || a.agentEditName.GetUntracked() != name ||
						a.agentEditDesc.GetUntracked() != description || a.agentEditPrompt.GetUntracked() != prompt {
						t.Error("a failed agent save changed the open form or its draft")
					}
				})
				for id, before := range inputs {
					views := screen.QueryMounted("id:" + id)
					if len(views) != 1 || uint64(views[0].ID) != before {
						t.Errorf("the agent save error replaced the %s input", id)
					}
				}
				panel := screen.Find("id:agent-form").Bounds()
				for _, id := range []string{"agent-cancel", "agent-save"} {
					settingsShellLabelFits(t, screen.Find("id:"+id), panel)
				}
				form := screen.Find("id:agent-editor-scroll").Bounds()
				if form.Size.Height < viewkit.PanelControlSize*core.Points(scale) {
					t.Errorf("the save error consumed the editable agent form: form=%v scale=%g", form, scale)
				}
				errors := screen.QueryMounted("text:" + problem)
				if len(errors) != 1 {
					t.Errorf("the complete agent save error must remain readable: matched=%d", len(errors))
				} else if errors[0].MaxLines != 0 {
					t.Errorf("the complete agent save error is capped: maxLines=%d bounds=%v", errors[0].MaxLines, errors[0].Bounds())
				}
				if t.Failed() {
					return
				}
				errorView := errors[0]
				viewport := screen.Find("id:agent-error-scroll").Bounds()
				if viewport.Size.Height <= 0 || viewport.Origin.Y < panel.Origin.Y || viewport.Origin.Y+viewport.Size.Height > panel.Origin.Y+panel.Size.Height {
					t.Errorf("the agent error viewport escapes its dialog: viewport=%v panel=%v", viewport, panel)
				}
				if bounds := errorView.Bounds(); bounds.Origin.X < viewport.Origin.X-1 || bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
					t.Errorf("the agent error overlaps its scrollbar inset: error=%v viewport=%v", bounds, viewport)
				}
				if errorView.Bounds().Size.Height > viewport.Size.Height+1 {
					before := errorView.Bounds().Origin.Y
					screen.Scroll("id:agent-error-scroll", errorView.Bounds().Size.Height)
					after := screen.Find("id:agent-error").Bounds()
					if after.Origin.Y >= before || after.Origin.Y+after.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
						t.Errorf("the final agent error line cannot be scrolled into view: before=%g after=%v viewport=%v", before, after, viewport)
					}
				}
				if (scale == 2 && height == 520) || (scale == 1 && height == 640) {
					shot(screen, fmt.Sprintf("ui-audit/agent-save-failure-font%g-height%g", scale, height))
				}
				screen.ScrollIntoView("id:agent-field-prompt")
				screen.Focus("id:agent-field-prompt")
				screen.Key("mod+end")
				const correction = "Instructions de récupération."
				screen.Type("id:agent-field-prompt", correction)
				onNativeUI(t, screen, a, func() {
					if a.agentEditPrompt.GetUntracked() != prompt+correction {
						t.Error("the failed agent form did not accept a correction")
					}
				})
				if views := screen.QueryMounted("id:agent-field-prompt"); len(views) != 1 || uint64(views[0].ID) != inputs["agent-field-prompt"] {
					t.Error("editing a failed agent form replaced the prompt input")
				}
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, original, 0o600); err != nil {
					t.Fatal(err)
				}
				screen.Press("id:agent-save")
				screen.WaitUntil(5*time.Second, func() bool {
					var saved bool
					onNativeUI(t, screen, a, func() {
						saved = !a.agentWriting.GetUntracked() && a.agentEditKey.GetUntracked() == "" && a.agentManageErr.GetUntracked() == ""
					})
					return saved
				})
				list := a.customAgents()
				if len(list) != 2 || list[0].ID != existing.ID || list[0].Prompt != existing.Prompt || list[1].ID != key ||
					list[1].Name != name || list[1].Description != description || list[1].Prompt != prompt+correction {
					t.Errorf("retrying the agent save lost its draft or an existing agent: agents=%+v", list)
				}
				if len(screen.Query("id:agent-form")) != 0 {
					t.Error("a successful agent save retained the failed editor")
				}
			})
		}
	}
}
