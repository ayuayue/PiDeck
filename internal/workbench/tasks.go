//go:build !js && !android && !ios

package workbench

// Scheduled tasks: a prompt, a project and a cron expression. A
// background ticker finds due occurrences, starts a fresh session on the
// chosen backend (pi or ACP), sends the prompt and records how it went.
// The list and its run history live in tasks.json beside the config.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/schedule"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// Task statuses, as the list and the history show them.
const (
	taskRunning     = "running"
	taskOK          = "ok"
	taskFailed      = "failed"
	taskTimeout     = "timeout"
	taskSkipped     = "skipped"
	taskCancelled   = "cancelled"
	taskInterrupted = "interrupted"
)

// taskHistoryLimit bounds the run list on disk.
const taskHistoryLimit = 200

// defaultTaskTimeout is a run's limit when the task leaves it empty.
const defaultTaskTimeout = 30 * time.Minute

// scheduledTask is one task from tasks.json.
type scheduledTask struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Prompt    string `json:"prompt"`
	Project   string `json:"project"`
	Cron      string `json:"cron"`
	Backend   string `json:"backend,omitempty"`
	ACPPreset string `json:"acpPreset,omitempty"`
	Persona   string `json:"persona,omitempty"`
	Enabled   bool   `json:"enabled"`
	// TimeoutMin bounds a run; 0 uses the default.
	TimeoutMin      int       `json:"timeoutMin,omitempty"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
	LastScheduledAt time.Time `json:"lastScheduledAt,omitempty"`
	LastRunAt       time.Time `json:"lastRunAt,omitempty"`
	LastStatus      string    `json:"lastStatus,omitempty"`
}

// taskRun is one execution of a task.
type taskRun struct {
	ID        string    `json:"id"`
	TaskID    string    `json:"taskId"`
	TaskName  string    `json:"taskName"`
	SessionID string    `json:"sessionId,omitempty"`
	Trigger   string    `json:"trigger"` // schedule, catch-up, manual
	Status    string    `json:"status"`
	StartedAt time.Time `json:"startedAt"`
	EndedAt   time.Time `json:"endedAt,omitempty"`
	Error     string    `json:"error,omitempty"`
}

// tasksFile is what tasks.json holds.
type tasksFile struct {
	Version int              `json:"version"`
	Tasks   []*scheduledTask `json:"tasks"`
	Runs    []taskRun        `json:"runs"`
}

// tasksPath is where the list lives.
func (a *app) tasksPath() string {
	if a == nil || a.st == nil {
		return ""
	}
	return filepath.Join(a.st.dir, "tasks.json")
}

// loadTasks reads the list and marks runs a restart interrupted.
func (a *app) loadTasks() {
	path := a.tasksPath()
	if path == "" {
		return
	}
	now := time.Now()
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var file tasksFile
	if json.Unmarshal(raw, &file) != nil {
		return
	}
	tasks := file.Tasks[:0]
	for _, t := range file.Tasks {
		if t == nil {
			continue
		}
		normalizeTask(t, now)
		tasks = append(tasks, t)
	}
	file.Tasks = tasks
	for i := range file.Runs {
		if file.Runs[i].Status != taskRunning {
			continue
		}
		file.Runs[i].Status = taskInterrupted
		file.Runs[i].EndedAt = now
		file.Runs[i].Error = apptext.T("应用在运行结束前退出")
	}
	a.taskMu.Lock()
	a.tasks = file.Tasks
	a.taskRuns = trimTaskRuns(file.Runs)
	a.taskMu.Unlock()
	a.bumpTaskRev()
}

// normalizeTask fills defaults and trims fields.
func normalizeTask(t *scheduledTask, now time.Time) {
	if t == nil {
		return
	}
	t.ID = strings.TrimSpace(t.ID)
	t.Name = strings.TrimSpace(t.Name)
	t.Prompt = strings.TrimSpace(t.Prompt)
	t.Project = strings.TrimSpace(t.Project)
	t.Cron = strings.TrimSpace(t.Cron)
	if t.Backend != "acp" {
		t.Backend = "pi"
	}
	if t.Cron == "" {
		t.Cron = "0 9 * * *"
	}
	if t.CreatedAt.IsZero() {
		t.CreatedAt = now
	}
	if t.LastScheduledAt.IsZero() {
		t.LastScheduledAt = t.CreatedAt
	}
	if t.TimeoutMin < 0 {
		t.TimeoutMin = 0
	}
}

// trimTaskRuns keeps the newest runs.
func trimTaskRuns(runs []taskRun) []taskRun {
	sort.SliceStable(runs, func(i, j int) bool { return runs[i].StartedAt.After(runs[j].StartedAt) })
	if len(runs) > taskHistoryLimit {
		runs = runs[:taskHistoryLimit]
	}
	return runs
}

// taskList is a copy for the UI.
func (a *app) taskList() []*scheduledTask {
	a.taskMu.Lock()
	defer a.taskMu.Unlock()
	out := make([]*scheduledTask, 0, len(a.tasks))
	for _, t := range a.tasks {
		cp := *t
		out = append(out, &cp)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// taskRunList is a copy of the history, newest first.
func (a *app) taskRunList() []taskRun {
	a.taskMu.Lock()
	defer a.taskMu.Unlock()
	out := make([]taskRun, len(a.taskRuns))
	copy(out, a.taskRuns)
	return out
}

// taskByID finds one task.
func (a *app) taskByID(id string) *scheduledTask {
	a.taskMu.Lock()
	defer a.taskMu.Unlock()
	for _, t := range a.tasks {
		if t.ID == id {
			cp := *t
			return &cp
		}
	}
	return nil
}

// bumpTaskRev redraws the task windows when there is a scope.
func (a *app) bumpTaskRev() {
	if a.taskRev != nil {
		a.taskRev.Update(func(n int) int { return n + 1 })
	}
}

// taskSession creates the fresh session a run uses.
func (a *app) taskSession(t scheduledTask) (*session, error) {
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
	var preset *acpPreset
	if t.Backend == "acp" {
		preset = a.acpPresetByID(t.ACPPreset)
		if preset == nil {
			return nil, fmt.Errorf("%s", apptext.T("找不到 ACP 预设：%s", t.ACPPreset))
		}
	}
	s := a.blankSession("task-"+newSessionID(), ws, t.Name)
	s.backend = "pi"
	if preset != nil {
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
	if t.Persona != "" && a.agentByID(t.Persona) != nil {
		a.setPersona(s, t.Persona)
	}
	a.sessionCreated(s, "task")
	return s, nil
}

// runTask starts the session, sends the prompt and waits for the turn.
func (a *app) runTask(t scheduledTask, runID string) {
	type started struct {
		s   *session
		err error
	}
	ch := make(chan started, 1)
	a.cx.Post(func() {
		s, err := a.taskSession(t)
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

// taskStatusLabel names a run status.
func taskStatusLabel(status string) string {
	switch status {
	case taskRunning:
		return apptext.T("运行中")
	case taskOK:
		return apptext.T("完成")
	case taskFailed:
		return apptext.T("失败")
	case taskTimeout:
		return apptext.T("超时")
	case taskSkipped:
		return apptext.T("跳过")
	case taskCancelled:
		return apptext.T("已停止")
	case taskInterrupted:
		return apptext.T("已中断")
	}
	return status
}

// taskNextRun is the next time the task fires, zero when it cannot.
func taskNextRun(t *scheduledTask, now time.Time) time.Time {
	if t == nil || !t.Enabled {
		return time.Time{}
	}
	at, err := schedule.Next(t.Cron, now)
	if err != nil {
		return time.Time{}
	}
	return at
}

// taskScheduleText describes the next run.
func (a *app) taskScheduleText(t *scheduledTask) string {
	next := taskNextRun(t, time.Now())
	if next.IsZero() {
		if !t.Enabled {
			return apptext.T("已暂停")
		}
		return apptext.T("表达式无效")
	}
	return apptext.T("下次 ") + next.Format("01-02 15:04")
}

// taskProjectLabel names a task's project.
func (a *app) taskProjectLabel(t *scheduledTask) string {
	if t == nil || t.Project == "" {
		return apptext.T("没有项目")
	}
	if ws := a.workspaceOf(t.Project); ws != nil {
		return ws.label()
	}
	return projectLabel(t.Project)
}

// taskBackendLabel names what a task runs on.
func (a *app) taskBackendLabel(t *scheduledTask) string {
	if t != nil && t.Backend == "acp" {
		label := "ACP"
		if p := a.acpPresetByID(t.ACPPreset); p != nil {
			label = "ACP · " + p.Name
		}
		return label
	}
	return "pi"
}
