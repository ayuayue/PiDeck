//go:build !js && !android && !ios

package workbench

// Step-by-step plan execution: a plan's numbered steps are sent one at a
// time, and the user decides between steps whether to go on. The decision
// comes from the turn.done event, so it works for pi and ACP alike.

import (
	"fmt"
	"regexp"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// planStepLine matches a numbered or bulleted step.
var planStepLine = regexp.MustCompile(`^\s*(?:\d{1,2}[.、)]|[-*•])\s+(.+)$`)

// planSteps pulls the steps out of a plan's Markdown.
func planSteps(text string) []string {
	var out []string
	for _, line := range strings.Split(text, "\n") {
		m := planStepLine.FindStringSubmatch(strings.TrimSpace(line))
		if m == nil {
			continue
		}
		step := strings.TrimSpace(m[1])
		step = strings.TrimPrefix(step, "**")
		step = strings.TrimSuffix(step, "**")
		step = strings.TrimSpace(step)
		if step == "" {
			continue
		}
		out = append(out, viewkit.FirstLine(step, 400))
		if len(out) >= 20 {
			break
		}
	}
	return out
}

// planAdvance says what follows a plan step's turn.
type planAdvance int

const (
	planGoOn planAdvance = iota
	planFinished
	planStopped
)

// planNext decides what follows a step given the turn's status.
func planNext(s *session, status string) planAdvance {
	if s == nil || !s.planActive {
		return planStopped
	}
	if status != "completed" {
		return planStopped
	}
	if s.planIndex+1 >= len(s.planSteps) {
		return planFinished
	}
	return planGoOn
}

// planStepPrompt wraps one step with its place in the plan.
func planStepPrompt(s *session) string {
	if s == nil || s.planIndex < 0 || s.planIndex >= len(s.planSteps) {
		return ""
	}
	return apptext.T("按计划执行第 %d/%d 步，只做这一步，完成后停下：", s.planIndex+1, len(s.planSteps)) +
		"\n\n" + s.planSteps[s.planIndex]
}

// executePlanSteps starts a plan one step at a time.
func (a *app) executePlanSteps(s *session, t turn) {
	if s == nil || t.running() || t.Final == "" {
		return
	}
	steps := planSteps(t.Final)
	if len(steps) < 2 {
		a.toast(ui.ToastInfo, "这个计划没有可逐步执行的步骤", "计划里至少要有两条编号或列表项。")
		return
	}
	s.planSteps, s.planIndex, s.planActive, s.planWaiting = steps, 0, true, false
	a.bumpSessionUI(s)
	a.runPlanStep(s)
}

// runPlanStep sends the current step.
func (a *app) runPlanStep(s *session) {
	if s == nil || !s.planActive {
		return
	}
	if s.planIndex < 0 || s.planIndex >= len(s.planSteps) {
		return
	}
	a.submitTurn(s, planStepPrompt(s), nil, false)
}

// onPlanTurn moves the plan along when a step's turn ends.
func (a *app) onPlanTurn(ev appEvent) {
	s := ev.Session
	if s == nil || !s.planActive || s.planWaiting {
		return
	}
	switch planNext(s, ev.Data["status"]) {
	case planStopped:
		s.planActive = false
		s.planSteps = nil
		a.bumpSessionUI(s)
		a.emit(eventPlanFinished, appEvent{Session: s, Data: map[string]string{"status": "stopped"}})
		a.toast(ui.ToastWarning, "逐步执行已停止", "这一轮没有完成。")
	case planFinished:
		steps := s.planIndex + 1
		s.planActive = false
		s.planSteps = nil
		a.bumpSessionUI(s)
		a.emit(eventPlanFinished, appEvent{Session: s, Data: map[string]string{"status": "finished", "steps": fmt.Sprintf("%d", steps)}})
		a.toast(ui.ToastSuccess, "计划执行完毕", fmt.Sprintf("共 %d 步。", steps))
	case planGoOn:
		s.planWaiting = true
		a.bumpSessionUI(s)
		if a.active() != s {
			a.notifyAsk(s)
		}
	}
}

// continuePlan sends the next step.
func (a *app) continuePlan(s *session) {
	if !s.planWaiting || s.busyNow() || s.showingAsk() != nil {
		return
	}
	s.planWaiting = false
	s.planIndex++
	a.bumpSessionUI(s)
	a.runPlanStep(s)
}

// stopPlan ends step-by-step execution.
func (a *app) stopPlan(s *session) {
	if !s.planWaiting {
		return
	}
	s.planActive, s.planWaiting = false, false
	s.planSteps = nil
	a.bumpSessionUI(s)
	a.toast(ui.ToastInfo, "已停止逐步执行", "")
}

// planStepConfirmation keeps the decision with the session that ran the step.
func (a *app) planStepConfirmation(s *session) core.Node {
	return core.Show{When: func() bool {
		s.uiSeq.Get()
		return s.planWaiting
	}, Then: func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		return core.View{TestID: "plan-ask", StyleFunc: func() core.Style { return askCardStyle(colors) }, Children: []core.Node{
			ui.Text(apptext.T("继续下一步？"), viewkit.PanelTextSize, ui.Semibold, colors.Text),
			ui.Text(apptext.T("第 %d 步完成，共 %d 步。下一步：", s.planIndex+1, len(s.planSteps)), 11, ui.Regular, colors.Faint),
			core.Text{Content: s.planSteps[s.planIndex+1], MaxLines: 3, EllipsizeMode: core.EllipsizeTail,
				Style: core.Style{FontSize: viewkit.PanelTextSize, LineHeight: viewkit.PanelLineHeight}, StyleFunc: ui.Colored(colors.Text)},
			core.View{Style: core.Style{Direction: core.Row, JustifyContent: core.JustifyEnd, Gap: 6}, Children: []core.Node{
				ui.Button{Text: apptext.T("停止"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, TestID: "plan-stop", OnPress: func() { a.stopPlan(s) }},
				ui.Button{Text: apptext.T("继续"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "plan-continue", OnPress: func() { a.continuePlan(s) },
					Disabled: func() bool { return s.busy() || s.showingAsk() != nil }},
			}},
		}}
	}}
}
