//go:build !js && !android && !ios

package workbench

import (
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func newGitReadTestState(cx *core.Scope, dir string) *app {
	a := &app{
		cx: cx, git: newGitRepo(cx), langRev: core.NewSignal(cx, 0),
		activeID: core.NewSignal(cx, ""), activePane: core.NewSignal(cx, ""),
		gitBlameOpen: core.NewSignal(cx, false), gitBlamePath: core.NewSignal(cx, ""),
		gitBlameRev: core.NewSignal(cx, 0), gitBlameErr: core.NewSignal(cx, ""), gitBlameBusy: core.NewSignal(cx, false),
		gitFileHistoryOpen: core.NewSignal(cx, false), gitFileHistoryPath: core.NewSignal(cx, ""),
		gitFileHistoryRev: core.NewSignal(cx, 0), gitFileHistoryErr: core.NewSignal(cx, ""), gitFileHistoryBusy: core.NewSignal(cx, false),
		gitUnpushedOpen: core.NewSignal(cx, false), gitUnpushedRev: core.NewSignal(cx, 0),
		gitUnpushedErr: core.NewSignal(cx, ""), gitUnpushedBusy: core.NewSignal(cx, false),
		review: &review{}, notifications: &notificationHistory{}, video: &videoHost{},
	}
	a.git.path, a.git.target = dir, localTarget
	a.git.state.Set(gitState{Upstream: "origin/main"})
	return a
}

type gitReadTestView struct {
	name, loadingID, rowID, empty string
	open                          func(*app, string)
	body                          func(*app) core.Node
	state                         func(*app) (*core.Signal[bool], *core.Signal[string], *core.Signal[int], int)
}

func gitReadTestViews() []gitReadTestView {
	return []gitReadTestView{
		{"unpushed", "git-unpushed-loading", "git-unpushed-row", "没有未推送的提交。",
			func(a *app, _ string) { a.openUnpushedCommits() }, (*app).gitUnpushedDialog,
			func(a *app) (*core.Signal[bool], *core.Signal[string], *core.Signal[int], int) {
				return a.gitUnpushedBusy, a.gitUnpushedErr, a.gitUnpushedRev, len(a.gitUnpushed)
			}},
		{"blame", "git-blame-loading", "blame-row", "这个文件还没有提交记录。",
			(*app).openBlame, (*app).blamePane,
			func(a *app) (*core.Signal[bool], *core.Signal[string], *core.Signal[int], int) {
				return a.gitBlameBusy, a.gitBlameErr, a.gitBlameRev, len(a.gitBlame)
			}},
		{"history", "git-file-history-loading", "git-history-row", "还没有改过这个文件。",
			(*app).openFileHistory, (*app).fileHistoryPane,
			func(a *app) (*core.Signal[bool], *core.Signal[string], *core.Signal[int], int) {
				return a.gitFileHistoryBusy, a.gitFileHistoryErr, a.gitFileHistoryRev, len(a.gitFileHistory)
			}},
	}
}

func gitReadResultPost(t *testing.T, a *app, v gitReadTestView, path string, posts <-chan func()) func() {
	t.Helper()
	v.open(a, path)
	if v.name != "unpushed" {
		nextGitBlamePost(t, posts)() // tab reveal is queued before the worker
	}
	return nextGitBlamePost(t, posts)
}

func TestGitReadLoadingResults(t *testing.T) {
	dir, run := gitFixture(t)
	for _, v := range gitReadTestViews() {
		for _, outcome := range []string{"rows", "empty", "error"} {
			// The bounded git blame command rejects an empty file; its empty
			// presentation is covered separately below.
			if v.name == "blame" && outcome == "empty" {
				continue
			}
			t.Run(v.name+"/"+outcome, func(t *testing.T) {
				a, posts := newGitBlameTestApp(t, dir)
				path := "note.txt"
				if outcome == "empty" {
					if v.name == "unpushed" {
						run("push", "origin", "main")
					} else {
						path = "never-committed.txt"
					}
				}
				if outcome == "error" {
					a.git.path = t.TempDir() // a real Git failure, without changing the process runner
				}
				publish := gitReadResultPost(t, a, v, path, posts)
				busy, errText, rev, _ := v.state(a)
				if !busy.GetUntracked() {
					t.Error("read is not marked busy before its result is published")
				}
				revision := rev.GetUntracked()
				publish()
				_, _, _, rows := v.state(a)
				if busy.GetUntracked() || rev.GetUntracked() != revision+1 {
					t.Errorf("completed read: busy=%v revision=%d, want false/%d", busy.GetUntracked(), rev.GetUntracked(), revision+1)
				}
				if (outcome == "error") != (errText.GetUntracked() != "") || (outcome == "rows") != (rows > 0) {
					t.Errorf("%s result: rows=%d error=%q", outcome, rows, errText.GetUntracked())
				}
			})
		}
	}
}

func TestGitReadLoadingIgnoresOldResults(t *testing.T) {
	dir, _ := gitFixture(t)
	for _, v := range gitReadTestViews() {
		for _, failed := range []bool{false, true} {
			for _, mode := range []string{"reopen", "project", "project-only", "close"} {
				name := v.name + "/" + mode
				if failed {
					name += "/error"
				}
				t.Run(name, func(t *testing.T) {
					a, posts := newGitBlameTestApp(t, dir)
					if failed {
						a.git.path = t.TempDir()
					}
					old := gitReadResultPost(t, a, v, "note.txt", posts)
					switch mode {
					case "project", "project-only":
						a.git.attach(nil)
						a.git.mu.Lock()
						a.git.path, a.git.target = dir, localTarget
						a.git.mu.Unlock()
						a.git.state.Set(gitState{Upstream: "origin/main"})
					case "reopen", "close":
						switch v.name {
						case "unpushed":
							a.gitUnpushedOpen.Set(false)
						case "blame":
							a.closePane(paneBlame)
						case "history":
							a.closePane(paneFileHistory)
						}
					}
					var current func()
					if mode != "close" && mode != "project-only" {
						a.git.path = dir
						current = gitReadResultPost(t, a, v, "note.txt", posts)
					}
					busy, errText, rev, rows := v.state(a)
					wasBusy, revision := busy.GetUntracked(), rev.GetUntracked()
					errText.Set("current notice")
					old()
					_, _, _, afterRows := v.state(a)
					if busy.GetUntracked() != wasBusy || rev.GetUntracked() != revision || errText.GetUntracked() != "current notice" || rows != afterRows {
						t.Errorf("old result changed current read: busy=%v revision=%d rows=%d error=%q", busy.GetUntracked(), rev.GetUntracked(), afterRows, errText.GetUntracked())
					}
					if current != nil {
						if !busy.GetUntracked() {
							t.Error("old completion cleared the newer request's busy state")
						}
						errText.Set("")
						current()
						_, _, _, afterRows = v.state(a)
						if busy.GetUntracked() || afterRows == 0 || rev.GetUntracked() != revision+1 {
							t.Errorf("current result did not finish: busy=%v rows=%d revision=%d", busy.GetUntracked(), afterRows, rev.GetUntracked())
						}
					}
				})
			}
		}
	}
}

func TestGitReadLoadingPresentation(t *testing.T) {
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	for _, v := range gitReadTestViews() {
		for _, outcome := range []string{"rows", "empty", "error"} {
			t.Run(v.name+"/"+outcome, func(t *testing.T) {
				var a *app
				screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
					a = newGitReadTestState(cx, "")
					a.gitUnpushedOpen.Set(true)
					busy, errText, _, _ := v.state(a)
					busy.Set(true)
					errText.Set("previous read failed")
					return v.body(a)
				}, nsgotest.Size(720, 420))
				if !screen.Exists("id:"+v.loadingID) || screen.Exists("text:"+v.empty) || screen.Exists("text:previous read failed") {
					t.Error("pending read must show loading before empty/error states")
				}
				a.cx.Post(func() {
					busy, errText, rev, _ := v.state(a)
					errText.Set("")
					switch outcome {
					case "rows":
						a.gitUnpushed = []gitCommit{{Short: "abc1234", Subject: "commit"}}
						a.gitFileHistory = []gitCommit{{Short: "abc1234", Subject: "commit"}}
						a.gitBlame = []blameRange{{Hash: "abc1234", Start: 1, End: 1, Subject: "commit"}}
					case "error":
						errText.Set("Git read failed")
					}
					busy.Set(false)
					rev.Update(func(n int) int { return n + 1 })
				})
				screen.Settle()
				if screen.Exists("id:" + v.loadingID) {
					t.Error("completed read still shows loading")
				}
				for _, check := range []struct {
					selector string
					want     bool
				}{
					{"id:" + v.rowID, outcome == "rows"},
					{"text:" + v.empty, outcome == "empty"},
					{"text:Git read failed", outcome == "error"},
				} {
					if got := screen.Exists(check.selector); got != check.want {
						t.Errorf("%s exists=%v, want %v", check.selector, got, check.want)
					}
				}
			})
		}
	}
}
