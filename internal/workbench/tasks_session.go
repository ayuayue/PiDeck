//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// taskSession registers a worker's prepared inputs after rechecking the project.
func (a *app) taskSession(t scheduledTask, preset *acpPreset, agents []agentPersona) (*session, error) {
	var ws *workspace
	for _, w := range a.workspaces.Get() {
		if w.Path == t.Project {
			ws = w
			break
		}
	}
	if ws == nil {
		return nil, fmt.Errorf("%s", apptext.T("项目不在列表里：%s", t.Project))
	}
	if !a.projectTrusted(ws) {
		return nil, fmt.Errorf("%s", apptext.T("项目还没有被信任"))
	}
	if t.Backend == "acp" && (preset == nil || preset.ID != t.ACPPreset) {
		return nil, fmt.Errorf("%s", apptext.T("找不到 ACP 预设：%s", t.ACPPreset))
	}
	s := a.blankSession("task-"+newSessionID(), ws, t.Name)
	s.backend = "pi"
	if t.Backend == "acp" {
		s.backend = "acp"
		s.acpPreset = preset.ID
	}
	ws.Sessions.Update(func(ss []*session) []*session { return append([]*session{s}, ss...) })
	a.touch(s)
	if a.st != nil {
		a.st.edit(func(c *config) {
			if c.Titles == nil {
				c.Titles = map[string]string{}
			}
			c.Titles[s.ID] = t.Name
		})
	}
	if t.Persona != "" && agentIn(a.withPluginAgents(agents), t.Persona) != nil {
		a.setPersona(s, t.Persona)
	}
	a.sessionCreated(s, "task")
	return s, nil
}

// runTask prepares file inputs off the graph before starting the task's turn.
func (a *app) runTask(t scheduledTask, runID string) {
	var preset *acpPreset
	if t.Backend == "acp" {
		preset = acpPresetIn(readACPPresetList(a.acpDir()), t.ACPPreset)
	}
	var agents []agentPersona
	if t.Persona != "" {
		agents = readAgentList(a.agentsDir())
	}
	timeout := defaultTaskTimeout
	if t.TimeoutMin > 0 {
		timeout = time.Duration(t.TimeoutMin) * time.Minute
	}
	a.cx.Post(func() {
		s, err := a.taskSession(t, preset, agents)
		if err != nil {
			a.finishTaskRun(t, runID, "", taskFailed, err.Error())
			return
		}
		turnID := a.submitTurn(s, t.Prompt, nil, false)
		if turnID == "" {
			a.finishTaskRun(t, runID, s.ID, taskFailed, apptext.T("没有开始运行"))
			return
		}
		a.watchTaskTurn(t, runID, s, turnID, timeout)
	})
}

// watchTaskTurn resolves the submitted turn and its deadline on the graph.
func (a *app) watchTaskTurn(t scheduledTask, runID string, s *session, turnID string, timeout time.Duration) {
	var stopWatching func()
	var stopTimer func() bool
	timedOut := false
	finish := func(status, why string) {
		stopWatching()
		stopTimer()
		if timedOut {
			status, why = taskTimeout, apptext.T("运行超过 %s，已停止", taskTimeoutText(timeout))
		}
		a.finishTaskRun(t, runID, s.ID, status, why)
	}
	a.cx.Batch(func() {
		stopTimer = a.cx.AfterFunc(timeout, func() {
			if status, why := taskTurnOutcome(s, turnID); status != "" {
				finish(status, why)
				return
			}
			timedOut = true
			// Allow the backend a short grace period to acknowledge stop.
			stopTimer = a.cx.AfterFunc(5*time.Second, func() { finish(taskTimeout, "") })
			a.stop(s)
		})
		stopWatching = a.cx.Effect(func() {
			if status, why := taskTurnOutcome(s, turnID); status != "" {
				finish(status, why)
			}
		})
	})
}

// taskTurnOutcome returns an empty status while the submitted turn is active.
func taskTurnOutcome(s *session, turnID string) (string, string) {
	for _, tt := range s.turns.Get() {
		if tt.ID != turnID {
			continue
		}
		// Pi can report an error before retrying the same turn.
		if tt.running() || (tt.Status == chat.Failed && tt.End.IsZero() && s.busy()) {
			return "", ""
		}
		switch tt.Status {
		case chat.Completed:
			return taskOK, ""
		case chat.Cancelled:
			return taskCancelled, apptext.T("运行被停止")
		case chat.Failed:
			if tt.Err != "" {
				return taskFailed, tt.Err
			}
			return taskFailed, apptext.T("这一轮失败了")
		}
		break
	}
	return taskFailed, apptext.T("会话没有正常结束")
}

// taskTimeoutText says a duration in the task list's words.
func taskTimeoutText(d time.Duration) string {
	if d%time.Minute == 0 {
		return fmt.Sprintf("%d 分钟", int(d/time.Minute))
	}
	return d.Round(time.Second).String()
}
