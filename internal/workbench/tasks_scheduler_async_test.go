//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestTaskLaterPendingOccurrenceStillRuns(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("the headless graph controls publication of both cursor writes")
	}
	screen, a := taskWriteFixture(t)
	_, release := holdTaskWriteQueue(t, screen, a)
	first := a.taskByID("first").LastScheduledAt.Add(time.Minute)
	later := first.Add(time.Minute)
	screen.Post(func() {
		a.taskTick(first)
		a.taskTick(later)
	})
	screen.Settle()
	release()
	// Both cursor writes finish before either publication can enqueue its run.
	taskWrites.Wait()
	screen.WaitUntil(5*time.Second, func() bool {
		runs := a.taskRunList()
		return len(runs) == 3 && runs[0].Status != taskRunning && taskQueueTail(a) == nil
	})
	file := readTaskFile(t, a)
	// An empty project intentionally stops taskSession before any agent starts.
	if file.Runs[0].Status != taskFailed || !strings.Contains(file.Runs[0].Error, "项目不在列表里") || !file.Tasks[0].LastScheduledAt.Equal(later) {
		t.Fatalf("the later occurrence was skipped because a stale one reserved the task: %+v", file)
	}
}

func TestTaskCompletionFlushesBeforeGraphPublication(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("the headless graph intentionally stops processing publication")
	}
	screen, a := taskWriteFixture(t)
	a.finishTaskRun(*a.taskByID("first"), "r1", "finished-session", taskOK, "")
	Shutdown()
	file := readTaskFile(t, a)
	if file.Runs[0].Status != taskOK || file.Runs[0].SessionID != "finished-session" || file.Runs[0].EndedAt.IsZero() || file.Tasks[0].LastStatus != taskOK {
		t.Fatalf("shutdown lost a reported completion that the graph had not published: %+v", file)
	}
	screen.Settle()
}
