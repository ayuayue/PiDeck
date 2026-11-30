package client

import (
	"net/http"
	"reflect"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
)

func TestMobileReviewSuccessPreservesNewerComment(t *testing.T) {
	for _, action := range []string{"comment", "review:approve", "review:comment", "review:request-changes"} {
		for _, edited := range []bool{false, true} {
			t.Run(action+map[bool]string{false: "/unchanged", true: "/edited"}[edited], func(t *testing.T) {
				a, posts := newConnectionTestApp(t)
				client, reads := newSessionReadServer(t)
				a.client = client
				openReviewForLifecycleTest(t, a, posts, reads, "/a")
				item := remotewire.ReviewItem{Kind: "pr", Number: 1}
				a.openReviewDetail(item)
				replySessionRead(t, posts, nextSessionRead(t, reads), http.StatusOK, remotewire.ReviewDetail{Item: item})
				a.reviewComment.Set("  submitted comment  ")
				if action == "comment" {
					a.sendReviewComment()
				} else {
					a.reviewConfirm(action)
					a.runReviewPending()
				}
				request := nextSessionRead(t, reads)
				want := ""
				if edited {
					want = "new unsent comment"
					a.reviewComment.Set(want)
				}
				replySessionRead(t, posts, request, http.StatusOK, map[string]bool{"ok": true})
				if got := a.reviewComment.GetUntracked(); got != want {
					t.Fatalf("comment after success = %q, want %q", got, want)
				}
				// A refresh must preserve the same draft after its own response too.
				for range 2 {
					read := nextSessionRead(t, reads)
					if read.path == "/api/review/detail" {
						replySessionRead(t, posts, read, http.StatusOK, remotewire.ReviewDetail{Item: item})
					} else {
						replySessionRead(t, posts, read, http.StatusOK, remotewire.ReviewList{})
					}
				}
				if got := a.reviewComment.GetUntracked(); got != want {
					t.Fatalf("comment after refresh = %q, want %q", got, want)
				}
			})
		}
	}
}

func TestMobileFailedSendCanRecoverTextAndImages(t *testing.T) {
	old := remotewire.Image{Name: "old.png", MimeType: "image/png", Data: []byte("old")}
	next := remotewire.Image{Name: "next.jpg", MimeType: "image/jpeg", Data: []byte("next")}
	screen, a, requests, release := startMobileDraftProtection(t, "/api/sessions/s1/prompt", http.StatusBadRequest,
		map[string]string{"error": "send failed"}, func(a *mobileApp) core.Node { return a.composer(a.cx) })
	defer release()
	screen.Post(func() {
		a.draft.Set("original message")
		a.pending.Set([]remotewire.Image{old})
		a.sendMessage()
	})
	screen.WaitUntil(5*time.Second, func() bool { return len(requests) > 0 })
	<-requests
	screen.Post(func() {
		a.draft.Set("new message")
		a.pending.Set([]remotewire.Image{next})
	})
	screen.Settle()
	release()
	screen.WaitUntil(5*time.Second, func() bool { return !a.sending.GetUntracked() })
	if !screen.Exists("id:mobile-failed-send-recover") {
		t.Fatal("failed send has no recovery action beside the current draft")
	}
	shot(screen, "ui-audit/failed-send-recovery")
	screen.Press("id:mobile-failed-send-copy")
	if screen.Clipboard != "original message" || a.draft.GetUntracked() != "new message" {
		t.Fatal("copying the failed message changed the newer draft or lost the old text")
	}
	screen.Press("id:mobile-failed-send-recover")
	if got := a.draft.GetUntracked(); got != "new message\n\noriginal message" {
		t.Fatalf("recovered draft = %q", got)
	}
	if got := a.pending.GetUntracked(); !reflect.DeepEqual(got, []remotewire.Image{next, old}) {
		t.Fatalf("recovered images = %+v, want current and failed attachments", got)
	}
	if screen.Exists("id:mobile-failed-send-recover") {
		t.Fatal("already recovered send can be appended twice")
	}
}

func TestMobileFailedSendsKeepSeparateRecoveryAndSession(t *testing.T) {
	screen, a, requests, release := startMobileDraftProtection(t, "/api/sessions/s1/prompt", http.StatusBadRequest,
		map[string]string{"error": "send failed"}, func(a *mobileApp) core.Node { return a.composer(a.cx) })
	defer release()
	for _, text := range []string{"first failed message", "second failed message"} {
		screen.Post(func() {
			a.draft.Set(text)
			a.sendMessage()
			a.draft.Set("current draft")
		})
		screen.WaitUntil(5*time.Second, func() bool { return len(requests) > 0 })
		<-requests
		release()
		screen.WaitUntil(5*time.Second, func() bool { return !a.sending.GetUntracked() })
	}
	screen.Post(func() { a.active.Set("s2") })
	screen.Settle()
	if screen.Exists("id:mobile-failed-send-recover") {
		t.Fatal("failed sends are offered in a different session")
	}
	screen.Post(func() { a.active.Set("s1") })
	screen.Settle()
	for _, text := range []string{"first failed message", "second failed message"} {
		screen.Press("id:mobile-failed-send-copy")
		if screen.Clipboard != text {
			t.Fatalf("failed send preview = %q, want %q", screen.Clipboard, text)
		}
		screen.Press("id:mobile-failed-send-recover")
	}
	if got := a.draft.GetUntracked(); got != "current draft\n\nfirst failed message\n\nsecond failed message" {
		t.Fatalf("recovered draft = %q", got)
	}
	if screen.Exists("id:mobile-failed-send-recover") {
		t.Fatal("recovery entries remain after both messages were recovered")
	}
}
