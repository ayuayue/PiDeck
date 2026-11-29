//go:build !js && !android && !ios

package workbench

import (
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestNativeSessionRetryScreens(t *testing.T) {
	if nsgotest.Target() == "" {
		t.Skip("native screenshot fixture")
	}
	built, screen, sess := startNativeSurfaceApp(t)
	const failure = "Connection error.: getaddrinfo ENOTFOUND billion-context.inline"
	onNativeUI(t, screen, built, func() {
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.draft.Set("")
		sess.turns.Set([]turn{{ID: "retry-screen", Prompt: "继续检查这个会话", Status: chat.Failed,
			Err: failure, Start: built.cx.Now().Add(-12 * time.Second)}})
		built.cfg.NotifyOnDone = false
		built.applyEvent(sess, piEvent{Type: "auto_retry_start", Attempt: 1, MaxAttempts: 3,
			DelayMs: 60000, ErrorMessage: failure})
	})
	screen.WaitFor("id:turn-retry-card", 5*time.Second)
	screen.WaitFor("id:turn-retry-card >> text:等待自动重试", 5*time.Second)
	shot(screen, "retry/waiting-light")
	screen.Resize(900, 560)
	screen.Settle()
	shot(screen, "retry/waiting-narrow")
	screen.Resize(1200, 760)
	onNativeUI(t, screen, built, func() {
		built.theme.Set("dark")
		built.applyTheme()
		built.applyEvent(sess, piEvent{Type: "agent_start"})
		built.applyEvent(sess, piEvent{Type: "message_start", Message: []byte(`{"role":"assistant"}`)})
	})
	screen.WaitFor("text:正在自动重试", 5*time.Second)
	shot(screen, "retry/attempt-dark")
	onNativeUI(t, screen, built, func() {
		built.applyEvent(sess, piEvent{Type: "auto_retry_end", Attempt: 3, FinalError: failure})
		built.applyEvent(sess, piEvent{Type: "agent_settled"})
	})
	screen.WaitFor("text:自动重试失败", 5*time.Second)
	screen.WaitFor("label:重试", 5*time.Second)
	shot(screen, "retry/exhausted-dark")
	onNativeUI(t, screen, built, func() {
		built.applyEvent(sess, piEvent{Type: "auto_retry_start", Attempt: 1, MaxAttempts: 3,
			DelayMs: 60000, ErrorMessage: failure})
		built.applyEvent(sess, piEvent{Type: "auto_retry_end", Attempt: 1, FinalError: "Retry cancelled"})
		built.applyEvent(sess, piEvent{Type: "agent_settled", Aborted: true})
	})
	screen.WaitFor("text:自动重试已停止", 5*time.Second)
	shot(screen, "retry/cancelled-dark")
}
