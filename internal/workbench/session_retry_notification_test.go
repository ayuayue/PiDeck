//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestRetryNotificationReachesSystemAndAppForEveryAttempt(t *testing.T) {
	a, screen, s := newAskApp(t)
	t.Cleanup(notificationHistoryWrites.Wait)
	screen.NotificationPermission = core.NotificationsGranted
	onNativeUI(t, screen, a, func() {
		a.cfg.NotifyOnWaiting = true
		a.cfg.NotifyOnlyHidden = false
		a.setupNotifications()
		s.turns.Set([]turn{{ID: "retry-turn", Prompt: "检查", Status: chat.Failed, Err: "connection failed", Start: a.cx.Now()}})
	})

	lastNotificationID := ""
	for i, delay := range []int64{2500, 5000} {
		attempt := i + 1
		onNativeUI(t, screen, a, func() {
			a.applyEvent(s, piEvent{Type: "auto_retry_start", Attempt: attempt, MaxAttempts: 3, DelayMs: delay})
		})
		screen.Advance(100 * time.Millisecond)
		if got := len(screen.Notifications); got != attempt {
			t.Fatalf("system notifications after retry %d = %d, want %d", attempt, got, attempt)
		}
		wantBody := apptext.T("会话“%s”出错，正在自动重试（第 %d / %d 次），%d 秒后再试。", "问一句话", attempt, 3, (delay+999)/1000)
		got := screen.Notifications[attempt-1]
		wantIDPrefix := fmt.Sprintf("%s%s:retry:%d:", sessionNotificationPrefix, s.ID, attempt)
		if !strings.HasPrefix(got.ID, wantIDPrefix) || got.Title != "问一句话" || got.Body != wantBody {
			t.Errorf("retry %d notification = %+v, want id prefix=%q title=%q body=%q", attempt, got, wantIDPrefix, "问一句话", wantBody)
		}
		lastNotificationID = got.ID
		if entries := a.notifications.entries.GetUntracked(); len(entries) != attempt || entries[0].Session != s.ID {
			t.Errorf("retry %d notification history = %+v, want %d entries for %q", attempt, entries, attempt, s.ID)
		}
	}

	screen.WaitFor("role:button 打开会话", 5*time.Second)
	onNativeUI(t, screen, a, func() { a.activeID.Set("") })
	screen.Press("role:button 打开会话")
	if got := a.activeID.GetUntracked(); got != s.ID {
		t.Errorf("in-app reminder opened %q, want %q", got, s.ID)
	}
	onNativeUI(t, screen, a, func() { a.activeID.Set("") })
	screen.PressNotification(lastNotificationID)
	screen.Settle()
	if got := a.activeID.GetUntracked(); got != s.ID {
		t.Errorf("system reminder opened %q, want %q", got, s.ID)
	}
}

func TestRetryNotificationRespectsWaitingPreference(t *testing.T) {
	a, screen, s := newAskApp(t)
	screen.NotificationPermission = core.NotificationsGranted
	onNativeUI(t, screen, a, func() {
		a.cfg.NotifyOnWaiting = false
		a.applyEvent(s, piEvent{Type: "auto_retry_start", Attempt: 1, MaxAttempts: 2, DelayMs: 1000})
	})
	screen.Advance(100 * time.Millisecond)
	if len(screen.Notifications) != 0 {
		t.Fatalf("disabled retry notifications posted: %v", screen.Notifications)
	}
	if got := len(a.notifications.entries.GetUntracked()); got != 0 {
		t.Fatalf("disabled retry notifications added %d history entries, want none", got)
	}
	if got := len(screen.QueryMounted("role:button 打开会话")); got != 0 {
		t.Fatalf("disabled retry notifications showed %d in-app actions, want none", got)
	}
}
