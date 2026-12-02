//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"
)

func TestRailArchiveCountsRefresh(t *testing.T) {
	for _, column := range []string{railTabProjects, railTabChat} {
		t.Run(column, func(t *testing.T) {
			project := t.TempDir()
			built, screen := railFixture(t, project)
			waitProjects(t, screen, 1)
			var ws *workspace
			screen.Post(func() {
				ws = built.workspaceOf(project)
				if column == railTabChat {
					ws = built.ensureChatWorkspace()
				}
				parent := built.blankSession("parent", ws, "父会话")
				parent.File = "/sessions/parent.jsonl"
				child := built.blankSession("child", ws, "子代理")
				child.Parent = parent.File
				fork := built.blankSession("fork", ws, "分叉会话")
				fork.Parent = parent.File
				built.cfg.ForkParents = map[string]string{"fork": "parent"}
				built.railExpanded.Set(map[string]bool{"parent": true})
				built.pinned.Set([]string{"child"})
				ws.Sessions.Set([]*session{parent, child, fork})
				ws.Pi.Set([]*session{parent, nil})
				built.openRailTab(column)
			})
			screen.Settle()
			count := "id:project-count >> text:"
			assertText := func(selector, want string) {
				t.Helper()
				screen.WaitUntil(5*time.Second, func() bool {
					nodes := screen.Query(selector)
					return len(nodes) == 1 && nodes[0].Text == want
				})
			}
			assertCount := func(want int) {
				t.Helper()
				if column == railTabChat {
					assertText("id:chat-total", fmt.Sprint(want))
				} else {
					screen.WaitFor(count+fmt.Sprint(want), 5*time.Second)
				}
			}
			assertCount(3)
			screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:session-row")) == 3 })

			// Archive only changes archiveRev; the original lists stay intact.
			screen.Post(func() { built.setArchived("parent", true) })
			assertCount(1)
			screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:session-row")) == 1 })
			screen.WaitFor("id:session-row >> text:分叉会话", 5*time.Second)
			if column == railTabProjects {
				assertText("id:project-total", "1")
				// A folded project's count must keep tracking archive changes.
				screen.Post(func() { ws.Expanded.Set(false) })
				screen.WaitForGone("id:session-row", 5*time.Second)
			}
			screen.Post(built.toggleShowArchived)
			assertCount(3)
			screen.Post(built.toggleShowArchived)
			assertCount(1)
			screen.Post(func() { built.setArchived("parent", false) })
			assertCount(3)
			screen.Post(func() { ws.Expanded.Set(true) })
			screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:session-row")) == 3 })
			// Search keeps the matching fork and its parent as context,
			// without changing the workspace's total session count.
			screen.Post(func() { built.filter.Set("分叉会话") })
			screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:session-row")) == 2 })
			assertCount(3)
			if column == railTabChat {
				screen.Post(func() {
					built.filter.Set("")
					built.openRailTab(railTabProjects)
				})
			}
			assertText("id:project-total", "1")
			// Removing a project also refreshes its row and the project total.
			screen.Post(func() {
				var kept []*workspace
				for _, item := range built.workspaces.GetUntracked() {
					if item.Chat {
						kept = append(kept, item)
					}
				}
				built.workspaces.Set(kept)
			})
			assertText("id:project-total", "0")
			screen.WaitForGone("id:project-row", 5*time.Second)
		})
	}
}

func TestRailRecentRefreshesAfterArchive(t *testing.T) {
	project := t.TempDir()
	built, screen := railFixture(t, project)
	waitProjects(t, screen, 1)
	screen.Post(func() {
		ws := built.workspaceOf(project)
		var list []*session
		for i := 0; i < recentPageSize+1; i++ {
			s := built.blankSession(fmt.Sprintf("recent-%02d", i), ws, fmt.Sprintf("最近会话 %02d", i))
			s.updated.Set(time.Date(2026, 12, 1, 0, i, 0, 0, time.UTC))
			list = append(list, s)
		}
		ws.Sessions.Set(list)
		built.openRailTab(railTabActivity)
	})
	screen.WaitFor("id:recent-recent-10", 5*time.Second)
	screen.WaitFor("id:recent-pages", 5*time.Second)
	screen.Post(func() { built.setArchived("recent-10", true) })
	screen.WaitForGone("id:recent-recent-10", 5*time.Second)
	screen.WaitForGone("id:recent-pages", 5*time.Second)
	screen.WaitFor("id:recent-recent-00", 5*time.Second)
	screen.Post(func() { built.setArchived("recent-10", false) })
	screen.WaitFor("id:recent-recent-10", 5*time.Second)
	screen.WaitFor("id:recent-pages", 5*time.Second)
	if got := len(screen.Query("id:recent-list >> role:button")); got < recentPageSize {
		t.Fatalf("recent list has %d buttons, want at least %d session rows", got, recentPageSize)
	}
}

func TestRailActivityCountsAfterArchive(t *testing.T) {
	project := t.TempDir()
	built, screen := railFixture(t, project)
	waitProjects(t, screen, 1)
	var waiting, running *session
	screen.Post(func() {
		ws := built.workspaceOf(project)
		waiting = built.blankSession("waiting", ws, "需要审批")
		running = built.blankSession("running", ws, "执行任务")
		ws.Sessions.Set([]*session{waiting, running})
		built.openRailTab(railTabActivity)
	})
	screen.WaitFor("text:需要确认 · 0", 5*time.Second)
	screen.WaitFor("text:正在运行 · 0", 5*time.Second)
	screen.Post(func() {
		waiting.askPending.Set(2)
		waiting.runningSig.Set(true)
		running.runningSig.Set(true)
		if got := built.activityCount(); got != 2 {
			t.Errorf("activity count = %d, want 2 distinct sessions", got)
		}
	})
	screen.WaitFor("text:需要确认 · 1", 5*time.Second)
	screen.WaitFor("text:正在运行 · 2", 5*time.Second)
	screen.WaitFor("id:activity-waiting-waiting", 5*time.Second)
	screen.WaitFor("id:activity-running-running", 5*time.Second)
	screen.Post(func() {
		built.setArchived("waiting", true)
		built.setArchived("running", true)
		if got := built.activityCount(); got != 2 {
			t.Errorf("archiving live work changed activity count to %d", got)
		}
	})
	screen.Settle()
	screen.WaitFor("text:需要确认 · 1", 5*time.Second)
	screen.WaitFor("text:正在运行 · 2", 5*time.Second)
	screen.WaitFor("id:activity-waiting-waiting", 5*time.Second)
	screen.WaitFor("id:activity-running-running", 5*time.Second)
	screen.Post(func() {
		waiting.askPending.Set(0)
		waiting.runningSig.Set(false)
		running.runningSig.Set(false)
		if got := built.activityCount(); got != 0 {
			t.Errorf("completed activity count = %d, want 0", got)
		}
	})
	screen.WaitFor("text:需要确认 · 0", 5*time.Second)
	screen.WaitFor("text:正在运行 · 0", 5*time.Second)
	screen.WaitForGone("id:activity-waiting-waiting", 5*time.Second)
	screen.WaitForGone("id:activity-running-running", 5*time.Second)
}
