//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/schedule"
	"github.com/nsgo-dev/nsgo/ui"
)

// openTaskDialog shows the list in the work area.
func (a *app) openTaskDialog() {
	a.taskErr.Set("")
	a.openPane(paneTasks)
}

// openTaskForm starts a new task with the active project filled in.
func (a *app) openTaskForm() {
	a.taskFormSeq++
	a.taskEditID.Set("")
	a.taskName.Set("")
	a.taskCron.Set("0 9 * * *")
	a.taskPrompt.Set("")
	project := ""
	if ws := a.activeWorkspace(); ws != nil {
		project = ws.Path
	}
	a.taskProject.Set(project)
	a.taskBackend.Set("pi")
	a.taskPreset.Set("")
	a.taskPersona.Set("")
	a.taskEnabled.Set(true)
	a.taskTimeout.Set("30")
	a.taskErr.Set("")
	a.taskFormOpen.Set(true)
}

// editTask loads one into the form.
func (a *app) editTask(id string) {
	t := a.taskByID(id)
	if t == nil {
		a.taskErr.Set("找不到这个任务")
		return
	}
	a.taskFormSeq++
	a.taskEditID.Set(t.ID)
	a.taskName.Set(t.Name)
	a.taskCron.Set(t.Cron)
	a.taskPrompt.Set(t.Prompt)
	a.taskProject.Set(t.Project)
	a.taskBackend.Set(t.Backend)
	a.taskPreset.Set(t.ACPPreset)
	a.taskPersona.Set(t.Persona)
	a.taskEnabled.Set(t.Enabled)
	if t.TimeoutMin > 0 {
		a.taskTimeout.Set(fmt.Sprint(t.TimeoutMin))
	} else {
		a.taskTimeout.Set("")
	}
	a.taskErr.Set("")
	a.taskFormOpen.Set(true)
}

// saveTaskForm validates the editor and writes the task. presets is the list
// the form last read; the UI never reads preset files here.
func (a *app) saveTaskForm(presets []acpPreset) {
	if a.taskSaving {
		return
	}
	name := strings.TrimSpace(a.taskName.GetUntracked())
	cron := strings.TrimSpace(a.taskCron.GetUntracked())
	prompt := strings.TrimSpace(a.taskPrompt.GetUntracked())
	project := strings.TrimSpace(a.taskProject.GetUntracked())
	backend := a.taskBackend.GetUntracked()
	preset := strings.TrimSpace(a.taskPreset.GetUntracked())
	persona := strings.TrimSpace(a.taskPersona.GetUntracked())
	timeoutText := strings.TrimSpace(a.taskTimeout.GetUntracked())
	timeout := 0
	if timeoutText != "" {
		n, err := strconv.Atoi(timeoutText)
		if err != nil || n <= 0 {
			a.taskErr.Set(apptext.T("超时时间要写成正整数分钟，留空用 30 分钟。"))
			return
		}
		timeout = n
	}
	switch {
	case name == "" || prompt == "":
		a.taskErr.Set(apptext.T("名称和提示词都要填。"))
		return
	case project == "":
		a.taskErr.Set(apptext.T("选一个项目。"))
		return
	}
	if _, err := schedule.Parse(cron); err != nil {
		a.taskErr.Set(apptext.T("执行时间看不懂：") + err.Error())
		return
	}
	if backend == "acp" {
		if preset == "" {
			if ws := a.workspaceOf(project); ws != nil {
				preset = ws.ACPPreset
			}
		}
		if preset == "" && len(presets) > 0 {
			preset = presets[0].ID
		}
		found := false
		for _, p := range presets {
			found = found || p.ID == preset
		}
		if !found {
			a.taskErr.Set(apptext.T("ACP 后端要选一个预设。"))
			return
		}
	}
	now := time.Now()
	edited := a.taskEditID.GetUntracked()
	id := edited
	if id == "" {
		id = newSessionID()
	}
	enabled := a.taskEnabled.GetUntracked()
	seq := a.taskFormSeq
	a.taskSaving = true
	a.taskErr.Set("")
	a.bumpTaskRev()
	a.editTasks(func(file *tasksFile) (bool, error) {
		if edited == "" {
			file.Tasks = append(file.Tasks, &scheduledTask{ID: id, Name: name, Prompt: prompt, Project: project,
				Cron: cron, Backend: backend, ACPPreset: preset, Persona: persona, Enabled: enabled,
				TimeoutMin: timeout, CreatedAt: now, UpdatedAt: now, LastScheduledAt: now})
			return true, nil
		}
		for _, t := range file.Tasks {
			if t.ID != edited {
				continue
			}
			oldCron, oldEnabled := t.Cron, t.Enabled
			t.Name, t.Prompt, t.Project, t.Cron = name, prompt, project, cron
			t.Backend, t.ACPPreset, t.Persona = backend, preset, persona
			t.Enabled, t.TimeoutMin, t.UpdatedAt = enabled, timeout, now
			// Editing the expression must not replay the old one.
			if oldCron != cron || (!oldEnabled && enabled) {
				t.LastScheduledAt = now
			}
			return true, nil
		}
		return false, fmt.Errorf("%s", apptext.T("找不到这个任务。"))
	}, false, func(err error) {
		a.taskSaving = false
		a.bumpTaskRev()
		current := seq == a.taskFormSeq && a.taskFormOpen.GetUntracked() && a.taskEditID.GetUntracked() == edited
		if err != nil {
			if current {
				a.taskErr.Set(err.Error())
			} else {
				a.toast(ui.ToastError, "保存失败", err.Error())
			}
			return
		}
		// Preserve any newer fields, but keep a successful create's identity
		// so the next save edits it instead of making a duplicate.
		if current {
			a.taskEditID.Set(id)
			a.taskErr.Set("")
		}
		a.toast(ui.ToastSuccess, "已保存定时任务", name)
	})
}

type taskFrequency int

const (
	taskCronExpression taskFrequency = iota
	taskHourly
	taskDaily
	taskWeekdays
	taskWeekly
	taskMonthly
)

type taskTiming struct {
	frequency     taskFrequency
	hour, minute  int
	weekday, date int
}

// readTaskTiming recognizes the choices the form can represent exactly.
// Everything else remains editable as an expression.
func readTaskTiming(expr string) taskTiming {
	timing := taskTiming{hour: 9, weekday: 1, date: 1}
	fields := strings.Fields(expr)
	if len(fields) != 5 || fields[3] != "*" {
		return timing
	}
	minute, err := strconv.Atoi(fields[0])
	if err != nil || minute < 0 || minute > 59 {
		return timing
	}
	timing.minute = minute
	if fields[1] == "*" && fields[2] == "*" && fields[4] == "*" {
		timing.frequency = taskHourly
		return timing
	}
	hour, err := strconv.Atoi(fields[1])
	if err != nil || hour < 0 || hour > 23 {
		return timing
	}
	timing.hour = hour
	switch {
	case fields[2] == "*" && fields[4] == "*":
		timing.frequency = taskDaily
	case fields[2] == "*" && fields[4] == "1-5":
		timing.frequency = taskWeekdays
	case fields[2] == "*":
		if day, err := strconv.Atoi(fields[4]); err == nil && day >= 0 && day <= 7 {
			timing.frequency, timing.weekday = taskWeekly, day%7
		}
	case fields[4] == "*":
		if day, err := strconv.Atoi(fields[2]); err == nil && day >= 1 && day <= 31 {
			timing.frequency, timing.date = taskMonthly, day
		}
	}
	return timing
}

func (t taskTiming) cron() string {
	switch t.frequency {
	case taskHourly:
		return fmt.Sprintf("%d * * * *", t.minute)
	case taskDaily:
		return fmt.Sprintf("%d %d * * *", t.minute, t.hour)
	case taskWeekdays:
		return fmt.Sprintf("%d %d * * 1-5", t.minute, t.hour)
	case taskWeekly:
		return fmt.Sprintf("%d %d * * %d", t.minute, t.hour, t.weekday)
	case taskMonthly:
		return fmt.Sprintf("%d %d %d * *", t.minute, t.hour, t.date)
	}
	return ""
}

// toggleTask switches one on or off.
func (a *app) toggleTask(id string, enabled bool) <-chan struct{} {
	now, seq := time.Now(), a.taskFormSeq
	return a.editTasks(func(file *tasksFile) (bool, error) {
		for _, t := range file.Tasks {
			if t.ID != id {
				continue
			}
			t.Enabled, t.UpdatedAt, t.LastScheduledAt = enabled, now, now
			return true, nil
		}
		return false, nil
	}, false, func(err error) { a.taskEditResult(seq, err) })
}

// removeTask deletes one and keeps its history.
func (a *app) removeTask(id string) {
	seq := a.taskFormSeq
	a.editTasks(func(file *tasksFile) (bool, error) {
		for i, t := range file.Tasks {
			if t.ID == id {
				file.Tasks = append(file.Tasks[:i], file.Tasks[i+1:]...)
				return true, nil
			}
		}
		return false, nil
	}, false, func(err error) {
		a.taskEditResult(seq, err)
		if err == nil {
			a.toast(ui.ToastInfo, "已删除定时任务", "")
		}
	})
}

// runTaskNow starts a task by hand.
func (a *app) runTaskNow(id string) <-chan struct{} {
	t := a.taskByID(id)
	if t == nil {
		a.toast(ui.ToastWarning, "找不到这个任务", "")
		return nil
	}
	return a.enqueueTaskRun(*t, time.Now(), "manual")
}
