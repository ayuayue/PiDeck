package client

import (
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileReviewKeepsCommentDuringDetailUpdates(t *testing.T) {
	for _, change := range []string{"comment-added", "body-added", "checks-added", "confirmation"} {
		t.Run(change, func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			var a *mobileApp
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newMobileApp(cx)
				a.reviewDetail.Set(remotewire.ReviewDetail{
					Item:     remotewire.ReviewItem{Number: 1, Kind: "pr", State: "OPEN", Title: "Review in progress"},
					Comments: []remotewire.ReviewComment{{Author: "reviewer", Body: "Original comment"}},
				})
				a.reviewDetailOpen.Set(true)
				return a.reviewDetailSheet()
			}, nsgotest.Size(360, 568), nsgotest.Environment(core.Environment{ReduceMotion: true}))
			screen.ScrollIntoView("id:mobile-review-comment")
			screen.Type("id:mobile-review-comment", "partial review")
			before := screen.Find("id:mobile-review-comment")
			if !before.Focused {
				t.Fatal("comment input did not receive focus")
			}
			done := make(chan struct{})
			a.cx.Post(func() {
				detail := a.reviewDetail.GetUntracked()
				switch change {
				case "comment-added":
					detail.Comments = append(detail.Comments, remotewire.ReviewComment{Author: "other-reviewer", Body: "Arrived while typing"})
				case "body-added":
					detail.Body = "Description arrived while typing."
				case "checks-added":
					detail.Checks = []remotewire.ReviewCheck{{Name: "Build", State: "success"}}
				case "confirmation":
					a.reviewPending.Set("review:approve")
				}
				if change != "confirmation" {
					a.reviewDetail.Set(detail)
				}
				close(done)
			})
			screen.WaitUntil(5*time.Second, func() bool {
				select {
				case <-done:
					return true
				default:
					return false
				}
			})
			screen.Settle()
			after := screen.Find("id:mobile-review-comment")
			if after.ID != before.ID || after.Text != "partial review" || !after.Focused {
				t.Fatalf("detail update replaced or blurred the comment: before=%v after=%v text=%q focused=%v", before.ID, after.ID, after.Text, after.Focused)
			}
			screen.ScrollIntoView("id:mobile-review-comment")
			screen.Type("id:mobile-review-comment", " continued")
			if got := screen.Find("id:mobile-review-comment").Text; got != "partial review continued" {
				t.Fatalf("comment could not continue after the detail update: %q", got)
			}
		})
	}
}
