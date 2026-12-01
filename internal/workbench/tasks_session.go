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

// runTask runs on the task worker. File reads finish before graph publication;
// the callback only validates the current project and registers the session.
func (a *app) runTask(t scheduledTask, runID string) {
	type started struct {
		s   *session
		err error
	}
	var preset *acpPreset
	if t.Backend == "acp" {
		preset = acpPresetIn(readACPPresetList(a.acpDir()), t.ACPPreset)
	}
	var agents []agentPersona
	if t.Persona != "" {
		agents = readAgentList(a.agentsDir())
	}
	ch := make(chan started, 1)
	a.cx.Post(func() {
		s, err := a.taskSession(t, preset, agents)
		if err != nil {
			ch <- started{err: err}
			return
		}
		a.submitTurn(s, t.Prompt, nil, false)
		ch <- started{s: s}
	})
	res := <-ch
	if res.err != nil {
		a.finishTaskRun(t, runID, "", taskFailed, res.err.Error())
		return
	}
	s := res.s
	timeout := defaultTaskTimeout
	if t.TimeoutMin > 0 {
		timeout = time.Duration(t.TimeoutMin) * time.Minute
	}
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if !s.runningSig.GetUntracked() {
			break
		}
		time.Sleep(time.Second)
	}
	if s.runningSig.GetUntracked() {
		a.cx.Post(func() { a.stop(s) })
		for i := 0; i < 5 && s.runningSig.GetUntracked(); i++ {
			time.Sleep(time.Second)
		}
		a.finishTaskRun(t, runID, s.ID, taskTimeout, apptext.T("运行超过 %s，已停止", taskTimeoutText(timeout)))
		return
	}
	status, why := taskTurnOutcome(s)
	a.finishTaskRun(t, runID, s.ID, status, why)
}

// taskTurnOutcome reads the last turn's result.
func taskTurnOutcome(s *session) (string, string) {
	if s == nil {
		return taskFailed, apptext.T("没有创建会话")
	}
	ts := s.turns.GetUntracked()
	if len(ts) == 0 {
		return taskFailed, apptext.T("没有开始运行")
	}
	tt := ts[len(ts)-1]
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
	return taskFailed, apptext.T("会话没有正常结束")
}

// taskTimeoutText says a duration in the task list's words.
func taskTimeoutText(d time.Duration) string {
	if d%time.Minute == 0 {
		return fmt.Sprintf("%d 分钟", int(d/time.Minute))
	}
	return d.Round(time.Second).String()
}
