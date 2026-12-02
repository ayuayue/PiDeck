//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
)

func agentWritesFixture(t *testing.T) (*app, func() func()) {
	t.Helper()
	a, next := fileActionsTestApp(t)
	cx := a.cx
	a.agentManageRev = core.NewSignal(cx, 0)
	a.agentManageErr = core.NewSignal(cx, "")
	a.agentWriting = core.NewSignal(cx, false)
	a.agentEditID = core.NewSignal(cx, "")
	a.agentEditKey = core.NewSignal(cx, "")
	a.agentEditName = core.NewSignal(cx, "")
	a.agentEditDesc = core.NewSignal(cx, "")
	a.agentEditPrompt = core.NewSignal(cx, "")
	return a, next
}

func fillAgentForm(a *app, id, prompt string) {
	a.agentEditKey.Set(id)
	a.agentEditName.Set("Helper")
	a.agentEditPrompt.Set(prompt)
}

func agentToastSeen(a *app, title string) bool {
	for _, event := range a.diagSnapshot() {
		if strings.Contains(event.Text, title) {
			return true
		}
	}
	return false
}

// Toasts post their own callbacks; run queued callbacks until the write ends.
func finishAgentWrite(t *testing.T, a *app, next func() func()) {
	t.Helper()
	for i := 0; a.agentWriting.GetUntracked(); i++ {
		if i == 8 {
			t.Fatal("agent write did not finish")
		}
		next()()
	}
}

func TestAgentSavePublishesOnPost(t *testing.T) {
	for _, mode := range []string{"unchanged", "edited-during-save", "failure", "failure-other-form"} {
		t.Run(mode, func(t *testing.T) {
			a, next := agentWritesFixture(t)
			id := "helper"
			if strings.HasPrefix(mode, "failure") {
				id = "review" // a built-in id, rejected by the worker's read
			}
			fillAgentForm(a, id, "Check")
			a.saveAgentForm()
			if !a.agentWriting.GetUntracked() || a.agentManageRev.GetUntracked() != 0 ||
				a.agentEditKey.GetUntracked() != id || len(a.diagSnapshot()) != 0 {
				t.Fatal("save published before its worker completed")
			}
			complete := next()
			a.saveAgentForm() // refused while the first save owns the file
			switch mode {
			case "edited-during-save":
				a.agentEditPrompt.Set("Check more")
			case "failure-other-form":
				a.editAgent(agentPersona{ID: "other", Name: "Other", Prompt: "Other prompt"})
			}
			fileActionsUIBarrier(t, a, next)
			complete()
			if a.agentWriting.GetUntracked() || a.fileOperationPending(a.customAgentsFile()) {
				t.Fatal("save did not release its reservation")
			}
			switch mode {
			case "unchanged":
				if a.agentEditKey.GetUntracked() != "" || a.agentManageRev.GetUntracked() != 1 || !a.isCustomAgent("helper") {
					t.Fatalf("saved form was not reset: key=%q rev=%d", a.agentEditKey.GetUntracked(), a.agentManageRev.GetUntracked())
				}
			case "edited-during-save":
				if a.agentEditPrompt.GetUntracked() != "Check more" || a.agentEditID.GetUntracked() != "helper" {
					t.Fatalf("later edit lost or still new: prompt=%q editing=%q", a.agentEditPrompt.GetUntracked(), a.agentEditID.GetUntracked())
				}
				a.saveAgentForm()
				finishAgentWrite(t, a, next)
				list := a.customAgents()
				if len(list) != 1 || list[0].Prompt != "Check more" || a.agentManageErr.GetUntracked() != "" {
					t.Fatalf("second save duplicated or failed: list=%+v err=%q", list, a.agentManageErr.GetUntracked())
				}
			case "failure":
				if !strings.Contains(a.agentManageErr.GetUntracked(), "已经有这个 id") || a.agentEditKey.GetUntracked() != id ||
					a.agentManageRev.GetUntracked() != 0 || len(a.customAgents()) != 0 {
					t.Fatalf("failure lost the form or wrote: err=%q key=%q", a.agentManageErr.GetUntracked(), a.agentEditKey.GetUntracked())
				}
			case "failure-other-form":
				if a.agentManageErr.GetUntracked() != "" || a.agentEditID.GetUntracked() != "other" || !agentToastSeen(a, "保存失败") {
					t.Fatalf("old failure reported on another form: err=%q id=%q diagnostics=%+v",
						a.agentManageErr.GetUntracked(), a.agentEditID.GetUntracked(), a.diagSnapshot())
				}
			}
		})
	}
}

func TestAgentSaveKeepsReopenedEditor(t *testing.T) {
	a, next := agentWritesFixture(t)
	writeAgentChoice(t, a, "Custom")
	agent := a.customAgents()[0]
	a.editAgent(agent)
	a.saveAgentForm()
	complete := next()
	a.resetAgentForm()
	a.editAgent(agent)
	key := a.agentEditKey.GetUntracked()
	complete()
	if a.agentEditKey.GetUntracked() != key || a.agentEditID.GetUntracked() != agent.ID {
		t.Fatal("a previous save closed the reopened editor")
	}
}

func TestAgentSaveRejectsInvalidFormWithoutWorker(t *testing.T) {
	a, _ := agentWritesFixture(t)
	fillAgentForm(a, "bad id", "Check")
	a.saveAgentForm()
	if a.agentWriting.GetUntracked() || !strings.Contains(a.agentManageErr.GetUntracked(), "id 只能包含") {
		t.Fatalf("invalid form started a write: writing=%t err=%q", a.agentWriting.GetUntracked(), a.agentManageErr.GetUntracked())
	}
}

func TestAgentDeleteSharesSaveReservation(t *testing.T) {
	t.Run("delete-first", func(t *testing.T) {
		a, next := agentWritesFixture(t)
		writeAgentChoice(t, a, "Custom")
		agent := agentPersona{ID: "custom", Name: "Custom", Prompt: "Custom instructions"}
		a.editAgent(agent)
		a.deleteAgent(agent)
		a.confirm()
		if !a.agentWriting.GetUntracked() || a.agentEditID.GetUntracked() != "custom" {
			t.Fatal("deletion published before its worker completed")
		}
		complete := next()
		a.agentEditPrompt.Set("Edited while deleting")
		a.saveAgentForm()
		a.deleteAgent(agent)
		a.confirm()
		if !agentToastSeen(a, "删除失败") {
			t.Fatalf("second deletion was not refused: %+v", a.diagSnapshot())
		}
		complete()
		if a.agentWriting.GetUntracked() || a.agentEditID.GetUntracked() != "" || len(a.customAgents()) != 0 ||
			!agentToastSeen(a, "已删除智能体") {
			t.Fatalf("deletion result: writing=%t editing=%q list=%+v", a.agentWriting.GetUntracked(), a.agentEditID.GetUntracked(), a.customAgents())
		}
	})
	t.Run("save-first", func(t *testing.T) {
		a, next := agentWritesFixture(t)
		writeAgentChoice(t, a, "Custom")
		fillAgentForm(a, "helper", "Check")
		a.saveAgentForm()
		complete := next()
		a.deleteAgent(agentPersona{ID: "custom", Name: "Custom"})
		a.confirm()
		if !agentToastSeen(a, "删除失败") {
			t.Fatalf("deletion overlapped a save: %+v", a.diagSnapshot())
		}
		complete()
		if list := a.customAgents(); len(list) != 2 || list[0].ID != "custom" || list[1].ID != "helper" {
			t.Fatalf("save and refused deletion produced %+v", list)
		}
	})
}
