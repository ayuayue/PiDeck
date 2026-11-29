//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestSessionAutoRetryCountdownAndRecovery(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	emit := func(record string) {
		t.Helper()
		var ev piEvent
		if err := json.Unmarshal([]byte(record), &ev); err != nil {
			t.Fatal(err)
		}
		built.onPiEvent(sess, ev)
		screen.Settle()
	}
	const original = "Connection error.: getaddrinfo ENOTFOUND billion-context.inline"
	var scheduled time.Time
	onNativeUI(t, screen, built, func() {
		scheduled = built.cx.Now()
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{{ID: "retry-live", Prompt: "继续检查", Status: chat.Running, Start: scheduled}})
		sess.runningSig.Set(true)
		built.cfg.NotifyOnDone = false
	})
	emit(`{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"` + original + `"}}`)
	emit(`{"type":"agent_end","willRetry":true}`)
	emit(`{"type":"auto_retry_start","attempt":1,"maxAttempts":3,"delayMs":120000,"errorMessage":"` + original + `"}`)
	screen.WaitFor("id:turn-retry-card", 5*time.Second)
	screen.WaitFor("id:turn-retry-card >> text:等待自动重试", 5*time.Second)
	screen.WaitFor("text:第 1 / 3 次重试", 5*time.Second)
	screen.WaitFor("text:"+original, 5*time.Second)
	if screen.Exists("label:重试") {
		t.Fatal("automatic retry also offers a second manual retry")
	}
	screen.WaitFor("id:turn-retry-stop", 5*time.Second)
	onNativeUI(t, screen, built, func() {
		turns := sess.turns.GetUntracked()
		if len(turns) != 1 || !turns[0].running() || turns[0].ID != "retry-live" {
			t.Errorf("retry lost its original running turn: %+v", turns)
		}
	})
	emit(`{"type":"agent_start"}`)
	emit(`{"type":"message_start","message":{"role":"assistant"}}`)
	screen.WaitFor("text:正在自动重试", 5*time.Second)
	screen.WaitForGone("text:秒后重试", 5*time.Second)
	onNativeUI(t, screen, built, func() {
		if turns := sess.turns.GetUntracked(); len(turns) != 1 || turns[0].Prompt != "继续检查" {
			t.Errorf("retry created a second turn or lost its prompt: %+v", turns)
		}
	})
	emit(`{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"连接已恢复，检查完成。"}]}}`)
	emit(`{"type":"auto_retry_end","success":true,"attempt":1}`)
	emit(`{"type":"agent_settled"}`)
	screen.WaitForGone("id:turn-retry-card", 5*time.Second)
	screen.WaitFor("text:连接已恢复，检查完成。", 5*time.Second)
	onNativeUI(t, screen, built, func() {
		last := sess.turns.GetUntracked()[0]
		if last.Status != chat.Completed || last.Err != "" || sess.status.GetUntracked() != statusIdle {
			t.Errorf("recovered turn remained failed: %+v, session=%v", last, sess.status.GetUntracked())
		}
	})
}

// Isolate the presentation clock from the full app's settling animations:
// a backend deadline must round up, count down and never become negative.
func TestSessionAutoRetryCardClock(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("precise manual-clock checks run headless")
	}
	var built *app
	var clock *core.Signal[time.Time]
	var started time.Time
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		started = cx.Now()
		clock = core.NewSignal(cx, started)
		built = &app{cx: cx}
		live := core.NewSignalFunc(cx, turn{ID: "clock", Status: chat.Waiting,
			Retry: turnRetry{Attempt: 1, MaxAttempts: 3, Active: true, Started: started,
				Next: started.Add(5500 * time.Millisecond), Error: "clock fixture"}}, nil)
		return built.turnRetryCard(nil, live.Get, clock.Get)
	}, nsgotest.Size(560, 220), nsgotest.ManualFrames())
	screen.WaitFor("text:6 秒后重试", time.Second)
	onNativeUI(t, screen, built, func() { clock.Set(started.Add(3 * time.Second)) })
	screen.WaitFor("text:3 秒后重试", time.Second)
	onNativeUI(t, screen, built, func() { clock.Set(started.Add(5500 * time.Millisecond)) })
	screen.WaitFor("text:正在自动重试", time.Second)
	screen.WaitForGone("text:秒后重试", time.Second)
}

func TestSessionAutoRetryExhaustionAndCancellation(t *testing.T) {
	for _, aborted := range []bool{false, true} {
		name := "exhausted"
		if aborted {
			name = "cancelled"
		}
		t.Run(name, func(t *testing.T) {
			built, screen, sess := startNativeSurfaceApp(t)
			emit := func(record string) {
				t.Helper()
				var ev piEvent
				if err := json.Unmarshal([]byte(record), &ev); err != nil {
					t.Fatal(err)
				}
				built.onPiEvent(sess, ev)
				screen.Settle()
			}
			onNativeUI(t, screen, built, func() {
				sess.loaded.Set(true)
				sess.readySig.Set(true)
				sess.turns.Set([]turn{{ID: "retry-last", Prompt: "重连", Status: chat.Failed, Err: "first failure", Start: built.cx.Now()}})
				sess.runningSig.Set(true)
				built.cfg.NotifyOnDone = false
			})
			emit(`{"type":"auto_retry_start","attempt":2,"maxAttempts":3,"delayMs":0,"errorMessage":"latest failure"}`)
			screen.WaitFor("text:正在自动重试", 5*time.Second)
			screen.WaitFor("text:第 2 / 3 次重试", 5*time.Second)
			if aborted {
				emit(`{"type":"auto_retry_end","success":false,"attempt":2,"finalError":"Retry cancelled"}`)
				emit(`{"type":"agent_settled","aborted":true}`)
				screen.WaitFor("text:自动重试已停止", 5*time.Second)
			} else {
				emit(`{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"last attempt failed"}}`)
				emit(`{"type":"auto_retry_end","success":false,"attempt":2,"finalError":"final transport failure"}`)
				emit(`{"type":"agent_settled"}`)
				screen.WaitFor("text:自动重试失败", 5*time.Second)
				screen.WaitFor("text:final transport failure", 5*time.Second)
				screen.WaitFor("label:重试", 5*time.Second)
			}
			screen.WaitForGone("id:turn-retry-stop", 5*time.Second)
			onNativeUI(t, screen, built, func() {
				turns := sess.turns.GetUntracked()
				want := chat.Failed
				if aborted {
					want = chat.Cancelled
				}
				if len(turns) != 1 || turns[0].Status != want || turns[0].End.IsZero() || sess.busyNow() {
					t.Errorf("retry did not settle: %+v, busy=%v", turns, sess.busyNow())
				}
			})
		})
	}
}
