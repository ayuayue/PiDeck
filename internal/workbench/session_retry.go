//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// turnRetry projects pi's retry events onto the same turn that failed.
// Next is a UI-clock deadline, not a timer that starts another request.
// pi alone owns the retry policy, delay and number of attempts.
type turnRetry struct {
	Attempt, MaxAttempts int
	Started, Next, End   time.Time
	Error                string
	Active               bool
}

func (a *app) retryScheduled(s *session, ev piEvent) {
	now := a.cx.Now()
	s.status.Set(statusWaiting)
	s.runningSig.Set(true)
	s.notice.Set(apptext.T("等待自动重试"))
	s.turns.Update(func(ts []turn) []turn {
		at := len(ts) - 1
		for at >= 0 && ts[at].System {
			at--
		}
		if at < 0 || (!ts[at].running() && ts[at].Status != chat.Failed) {
			ts = append(ts, turn{ID: fmt.Sprintf("t%d-%d", now.UnixNano(), len(ts)), Start: now})
			at = len(ts) - 1
		}
		t := &ts[at]
		started := t.Retry.Started
		if started.IsZero() || !t.Retry.Active {
			started = now
		}
		errText := ev.ErrorMessage
		if errText == "" {
			errText = t.Err
		}
		t.Retry = turnRetry{Attempt: ev.Attempt, MaxAttempts: ev.MaxAttempts, Started: started,
			Next: now.Add(time.Duration(max(0, ev.DelayMs)) * time.Millisecond), Error: errText, Active: true}
		t.Status, t.End, t.Err, t.Noticed = chat.Waiting, time.Time{}, "", ""
		return ts
	})
	a.notifyRetry(s, ev)
}

// A new agent/message start is evidence the wait ended. Do not create a
// second turn or lose the original prompt when the failed request resumes.
func (a *app) retryAttemptStarted(s *session) {
	s.turns.Update(func(ts []turn) []turn {
		for i := len(ts) - 1; i >= 0; i-- {
			if ts[i].System {
				continue
			}
			if !ts[i].Retry.Active || !ts[i].End.IsZero() {
				break
			}
			ts[i].Retry.Next = time.Time{}
			ts[i].Status, ts[i].Err = chat.Running, ""
			s.notice.Set("")
			break
		}
		return ts
	})
}

func (a *app) retryEnded(s *session, ev piEvent) {
	s.notice.Set("")
	s.turns.Update(func(ts []turn) []turn {
		for i := len(ts) - 1; i >= 0; i-- {
			t := &ts[i]
			if t.System {
				continue
			}
			if !t.Retry.Active || !t.End.IsZero() {
				break
			}
			t.Noticed = ""
			if ev.Success {
				t.Retry, t.Err, t.Status = turnRetry{}, "", chat.Running
				s.status.Set(statusRunning)
			} else {
				t.Retry.Active, t.Retry.End = false, a.cx.Now()
				if ev.Attempt > 0 {
					t.Retry.Attempt = ev.Attempt
				}
				t.Err = ev.FinalError
				if t.Err == "" {
					t.Err = ev.ErrorMessage
				}
				if t.Err == "" {
					t.Err = t.Retry.Error
				}
				t.Status = chat.Failed
				s.status.Set(statusFailed)
			}
			break
		}
		return ts
	})
}
