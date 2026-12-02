package client

import (
	"net/http"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileGitProgressFollowsActionAndRefresh(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	client, reads := newSessionReadServer(t)
	var a *mobileApp
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.client = client
		return a.gitSheet()
	}, nsgotest.Size(420, 760), nsgotest.ManualFrames())
	repo := remotewire.Git{IsRepo: true, Branch: "main"}
	screen.Post(func() { a.openGit("/project", "Project"); a.gitMsg.Set("keep this draft") })
	screen.WaitFor("text:正在读取仓库…", 5*time.Second)
	nextSessionRead(t, reads).reply <- sessionReadReply{status: http.StatusOK, body: repo}
	draft := screen.WaitFor("id:mobile-git-message", 5*time.Second)
	screen.Press("id:mobile-git-fetch")
	action := nextSessionRead(t, reads)
	if action.path != "/api/git/sync" {
		t.Fatalf("Git request = %q, want /api/git/sync", action.path)
	}
	mark := screen.WaitFor("id:mobile-git-progress", 5*time.Second)
	angle := mark.Animated.Rotate
	screen.Advance(200 * time.Millisecond)
	if got := screen.Find("id:mobile-git-progress"); got.Animated.Rotate == angle {
		t.Fatalf("Git activity did not rotate: angle=%v", got.Animated.Rotate)
	}
	if got := screen.Find("id:mobile-git-message"); got.ID != draft.ID || got.Text != "keep this draft" {
		t.Fatalf("Git activity replaced the input or changed its draft: id=%v text=%q", got.ID, got.Text)
	}
	action.reply <- sessionReadReply{status: http.StatusOK}
	screen.WaitFor("text:正在读取仓库…", 5*time.Second)
	refresh := nextSessionRead(t, reads)
	if refresh.path != "/api/git" {
		t.Fatalf("Git refresh = %q, want /api/git", refresh.path)
	}
	if got := screen.Find("id:mobile-git-progress"); got.ID != mark.ID {
		t.Fatal("Git activity remounted between the action and refresh")
	}
	refresh.reply <- sessionReadReply{status: http.StatusOK, body: repo}
	screen.WaitForGone("id:mobile-git-progress", 5*time.Second)
	screen.Press("id:mobile-git-fetch")
	failed := nextSessionRead(t, reads)
	screen.WaitFor("id:mobile-git-progress", 5*time.Second)
	failed.reply <- sessionReadReply{status: http.StatusBadRequest, body: map[string]string{"error": "fixture fetch failed"}}
	screen.WaitForGone("id:mobile-git-progress", 5*time.Second)
	if got := a.notice.GetUntracked(); got != "fixture fetch failed" {
		t.Fatalf("Git failure notice = %q", got)
	}
}

func TestMobileGitReadKeepsProjectVisit(t *testing.T) {
	for _, navigation := range []string{"project", "reopen", "connection"} {
		for _, status := range []int{http.StatusOK, http.StatusForbidden} {
			t.Run(navigation+"/"+http.StatusText(status), func(t *testing.T) {
				a, posts := newConnectionTestApp(t)
				client, reads := newSessionReadServer(t)
				a.client = client
				a.openGit("/a", "A")
				old := nextSessionRead(t, reads)
				project := "/a"
				if navigation == "project" {
					project = "/b"
				}
				if navigation == "connection" {
					a.disconnect()
					a.client = newSessionReadClient(client)
				} else {
					a.gitOpen.Set(false)
				}
				a.openGit(project, "current")
				a.gitErr.Set("current notice")
				replySessionRead(t, posts, old, status, remotewire.Git{IsRepo: true, Branch: "old", Files: []remotewire.GitFile{{Path: "old-only"}}})
				if a.gitState.GetUntracked().IsRepo || !a.gitBusy.GetUntracked() || a.gitErr.GetUntracked() != "current notice" {
					t.Fatal("old repository response replaced the current visit or released its loading state")
				}
				current := nextSessionRead(t, reads)
				replySessionRead(t, posts, current, http.StatusOK, remotewire.Git{IsRepo: true, Branch: "current"})
				if a.gitBusy.GetUntracked() || a.gitState.GetUntracked().Branch != "current" {
					t.Fatal("current repository did not load")
				}
			})
		}
	}
}

func TestMobileGitDiffKeepsLatestFile(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusBadRequest} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			a, posts := newConnectionTestApp(t)
			client, reads := newSessionReadServer(t)
			a.client = client
			a.openGit("/a", "A")
			replySessionRead(t, posts, nextSessionRead(t, reads), http.StatusOK, remotewire.Git{IsRepo: true})
			a.openGitDiff("same.txt")
			old := nextSessionRead(t, reads)
			a.gitDiffOpen.Set(false)
			a.openGitDiff("same.txt")
			current := nextSessionRead(t, reads)
			replySessionRead(t, posts, old, status, map[string]string{"patch": "old"})
			if !a.gitDiffBusy.GetUntracked() || a.gitDiffText.GetUntracked() != "" || a.gitDiffErr.GetUntracked() != "" {
				t.Fatal("old diff replaced the reopened file")
			}
			replySessionRead(t, posts, current, http.StatusOK, map[string]string{"patch": "current"})
			if a.gitDiffBusy.GetUntracked() || a.gitDiffText.GetUntracked() != "current" {
				t.Fatal("current diff did not load")
			}
		})
	}
}

func TestMobileGitActionsKeepProjectVisit(t *testing.T) {
	for _, action := range []string{"stage", "commit", "checkout", "sync"} {
		for _, status := range []int{http.StatusOK, http.StatusBadRequest} {
			t.Run(action+"/"+http.StatusText(status), func(t *testing.T) {
				a, posts := newConnectionTestApp(t)
				client, reads := newSessionReadServer(t)
				a.client = client
				open := func(project string) {
					a.openGit(project, project)
					replySessionRead(t, posts, nextSessionRead(t, reads), http.StatusOK, remotewire.Git{IsRepo: true, Branch: "main"})
				}
				start := func() {
					switch action {
					case "stage":
						a.gitStage("file.txt", true)
					case "commit":
						a.gitMsg.Set("message")
						a.commitGit()
					case "checkout":
						a.gitCheckout("feature")
					case "sync":
						a.gitSync("fetch")
					}
				}
				open("/a")
				start()
				old := nextSessionRead(t, reads)
				open("/b")
				if a.gitSending.GetUntracked() {
					t.Fatal("previous project kept new actions busy")
				}
				start()
				current := nextSessionRead(t, reads)
				a.notice.Set("current notice")
				a.gitMsg.Set("new draft")
				replySessionRead(t, posts, old, status, nil)
				if !a.gitSending.GetUntracked() || a.notice.GetUntracked() != "current notice" || a.gitMsg.GetUntracked() != "new draft" || a.gitBusy.GetUntracked() {
					t.Fatal("old action changed the current operation or refreshed another project")
				}
				replySessionRead(t, posts, current, http.StatusOK, nil)
				if a.gitSending.GetUntracked() {
					t.Fatal("current action did not finish")
				}
				replySessionRead(t, posts, nextSessionRead(t, reads), http.StatusOK, remotewire.Git{IsRepo: true, Branch: "current"})
				if a.gitState.GetUntracked().Branch != "current" {
					t.Fatal("current action did not refresh its project")
				}
			})
		}
	}
}
