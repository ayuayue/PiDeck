//go:build !js && !android && !ios

package workbench

import (
	"sync"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/schedule"
	"github.com/nsgo-dev/nsgo/ui"
)

// startTaskScheduler ticks in the background. State and queue ownership stay
// on the graph; occurrence scanning and persistence run in the write chain.
func (a *app) startTaskScheduler() {
	taskSchedMu.Lock()
	if taskSchedStop != nil {
		taskSchedMu.Unlock()
		return
	}
	stop := make(chan struct{})
	taskSchedStop = stop
	taskSchedMu.Unlock()
	go func() {
		ticker := time.NewTicker(20 * time.Second)
		defer ticker.Stop()
		a.cx.Post(func() { a.taskTick(time.Now()) })
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
				a.cx.Post(func() { a.taskTick(time.Now()) })
			}
		}
	}()
}

var (
	taskSchedMu   sync.Mutex
	taskSchedStop chan struct{}
)

func stopTaskScheduler() {
	taskSchedMu.Lock()
	if taskSchedStop != nil {
		close(taskSchedStop)
		taskSchedStop = nil
	}
	taskSchedMu.Unlock()
}

// taskTick uses the preceding queued state, so two pending ticks cannot claim
// the same occurrence or run a user edit whose write failed.
func (a *app) taskTick(now time.Time) {
	type due struct {
		task    scheduledTask
		at      time.Time
		trigger string
	}
	var runnable []due
	a.editTasks(func(file *tasksFile) (bool, error) {
		changed := false
		for _, t := range file.Tasks {
			if !t.Enabled {
				continue
			}
			last := t.LastScheduledAt
			if last.IsZero() {
				last = t.CreatedAt
			}
			if now.Sub(last) > 7*24*time.Hour {
				t.LastScheduledAt = now
				changed = true
				continue
			}
			at, ok := schedule.LatestOccurrence(t.Cron, last, now)
			if !ok {
				continue
			}
			t.LastScheduledAt = at
			changed = true
			trigger := "schedule"
			if now.Sub(at) >= time.Minute {
				trigger = "catch-up"
			}
			runnable = append(runnable, due{task: *t, at: at, trigger: trigger})
		}
		return changed, nil
	}, true, func(err error) {
		if err != nil {
			a.toast(ui.ToastError, "保存失败", err.Error())
		}
		for _, d := range runnable {
			a.enqueueTaskRun(d.task, d.at, d.trigger)
		}
	})
}

// enqueueTaskRun resolves and reserves the task in queue order, after earlier
// saves, deletions and cursor changes. Rejected occurrences never reserve it.
func (a *app) enqueueTaskRun(t scheduledTask, at time.Time, trigger string) <-chan struct{} {
	now := time.Now()
	run := taskRun{ID: newSessionID(), TaskID: t.ID, TaskName: t.Name, Trigger: trigger,
		Status: taskRunning, StartedAt: now}
	var skipped, recorded bool
	return a.editTasks(func(file *tasksFile) (bool, error) {
		for _, task := range file.Tasks {
			if task.ID != t.ID {
				continue
			}
			if trigger != "manual" && (!task.Enabled || task.LastScheduledAt.After(at)) {
				return false, nil
			}
			t = *task
			a.taskMu.Lock()
			if a.taskRunning == nil {
				a.taskRunning = map[string]bool{}
			}
			skipped = a.taskRunning[t.ID]
			if !skipped {
				a.taskRunning[t.ID] = true
			}
			a.taskMu.Unlock()
			if skipped {
				run.Status, run.EndedAt, run.Error = taskSkipped, now, apptext.T("上一次运行还没结束")
			}
			run.TaskName = t.Name
			file.Runs = trimTaskRuns(append(file.Runs, run))
			recorded = true
			return true, nil
		}
		return false, nil
	}, true, func(err error) {
		if !recorded {
			return
		}
		if err != nil {
			a.toast(ui.ToastError, "保存失败", err.Error())
		}
		if skipped {
			a.toast(ui.ToastWarning, "定时任务跳过了一次", apptext.T("%s 上一次运行还没结束。", t.Name))
			return
		}
		go a.runTask(t, run.ID)
	})
}

// finishTaskRun registers the completion directly from the worker. Shutdown
// can flush it even when the graph no longer processes publication callbacks.
func (a *app) finishTaskRun(t scheduledTask, runID, sessionID, status, why string) {
	now := time.Now()
	a.editTasks(func(file *tasksFile) (bool, error) {
		for i := range file.Runs {
			if file.Runs[i].ID != runID {
				continue
			}
			file.Runs[i].Status = status
			file.Runs[i].EndedAt = now
			file.Runs[i].Error = why
			if sessionID != "" {
				file.Runs[i].SessionID = sessionID
			}
			break
		}
		for _, task := range file.Tasks {
			if task.ID == t.ID {
				task.LastRunAt, task.LastStatus = now, status
				break
			}
		}
		a.taskMu.Lock()
		delete(a.taskRunning, t.ID)
		a.taskMu.Unlock()
		return true, nil
	}, true, func(err error) {
		if err != nil {
			a.toast(ui.ToastError, "保存失败", err.Error())
		}
		switch status {
		case taskOK:
			a.toast(ui.ToastSuccess, "定时任务完成", t.Name)
		case taskTimeout, taskFailed, taskInterrupted:
			a.toast(ui.ToastError, "定时任务失败", t.Name+"："+why)
		case taskCancelled, taskSkipped:
			title := taskStatusLabel(status)
			if why != "" {
				title += " · " + t.Name
			}
			a.toast(ui.ToastInfo, title, t.Name)
		}
	})
}
