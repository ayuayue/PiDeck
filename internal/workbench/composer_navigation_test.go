//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

func TestComposerDraftActionsStayInToolsMenu(t *testing.T) {
	a, screen, s := startNativeSurfaceApp(t)
	screen.Post(func() {
		s.draft.Set("原草稿")
		a.offerDraftChange(s, "原草稿", "改写结果")
	})
	screen.Settle()
	if screen.Exists("id:draft-change") || screen.Exists("text:草稿已更新") {
		t.Fatal("draft result still occupies a persistent composer banner")
	}
	if got := screen.Find("id:composer").Text; got != "改写结果" {
		t.Fatalf("applied draft = %q, want 改写结果", got)
	}
	screen.Press("id:composer-tools")
	screen.Press("id:draft-change-copy")
	if screen.Clipboard != "改写结果" {
		t.Fatalf("copied draft result = %q", screen.Clipboard)
	}
	screen.Press("id:composer-tools")
	screen.Press("id:draft-change-undo")
	if got := screen.Find("id:composer").Text; got != "原草稿" {
		t.Fatalf("undo restored %q, want 原草稿", got)
	}
	// Late results remain accessible without overwriting newer input.
	screen.Post(func() { a.offerDraftChange(s, "过期草稿", "晚到结果") })
	screen.Settle()
	if screen.Exists("id:draft-change") {
		t.Fatal("late result recreated the removed banner")
	}
	screen.Press("id:composer-tools")
	screen.Press("id:draft-change-apply")
	if got := screen.Find("id:composer").Text; got != "晚到结果" {
		t.Fatalf("explicit replacement = %q", got)
	}
	screen.Post(func() { s.draft.Set("继续编辑的新草稿") })
	screen.Press("id:composer-tools")
	screen.Press("id:draft-change-original")
	if screen.Clipboard != "原草稿" || screen.Find("id:composer").Text != "继续编辑的新草稿" {
		t.Fatal("copying the original changed the current draft or lost its snapshot")
	}
}

func TestParentNavigationStaysAboveConversation(t *testing.T) {
	a, screen, parent := startNativeSurfaceApp(t)
	var child *session
	screen.Post(func() {
		parent.agentClosed = true
		parent.File = "/fixture/navigation-parent.jsonl"
		parent.title.Set(strings.Repeat("父会话名称很长，", 12))
		child = a.makeSession(sessionMeta{ID: "navigation-child", Cwd: parent.WS, Parent: parent.File, Title: "子会话"}, parent.Target)
		child.agentClosed = true
		child.loaded.Set(true)
		child.turns.Set([]turn{{ID: "child-task", Prompt: "检查导航布局", Status: chat.Completed,
			Steps: []turnStep{{ID: "calls", Tools: []toolRun{{CallID: "review", Name: "Agent", Action: "子代理", Detail: "检查布局", Status: chat.Running}}}}}})
		child.draft.Set("保留子会话草稿")
		child.extWidgets = map[string][]string{"pi-deck-plan-todos": {"计划进度 1/1", "☑ 1. 核查布局"}}
		a.workspaceOf(parent.WS).Sessions.Update(func(list []*session) []*session { return append(list, child) })
		a.selectSession(child)
		a.offerDraftChange(child, "保留子会话草稿", "整理后的草稿")
	})
	screen.WaitFor("id:composer-subagent-parent", 5*time.Second)
	screen.WaitFor("id:todo-bar", 5*time.Second)
	screen.WaitFor("id:composer-delegations", 5*time.Second)
	for _, width := range []int{1280, 760} {
		screen.Resize(core.Points(width), 860)
		screen.Settle()
		nav := screen.Find("id:composer-subagent-context").Bounds()
		transcript := screen.Find("id:transcript").Bounds()
		if nav.Origin.Y+nav.Size.Height > transcript.Origin.Y+1 {
			t.Fatalf("parent navigation %+v is inside the conversation/composer area %+v", nav, transcript)
		}
		if screen.Exists("id:composer-column >> id:composer-subagent-parent") || screen.Exists("id:draft-change") {
			t.Fatal("parent navigation or draft banner remains in the composer stack")
		}
		// Progress panels may grow, fold or disappear without moving navigation.
		screen.Press("id:todo-bar")
		screen.Press("id:composer-delegation-toggle")
		if got := screen.Find("id:composer-subagent-context").Bounds(); got != nav {
			t.Fatalf("composer panels moved parent navigation from %+v to %+v", nav, got)
		}
		button := screen.Find("id:composer-subagent-parent").Bounds()
		if button.Origin.X < nav.Origin.X || button.Origin.X+button.Size.Width > nav.Origin.X+nav.Size.Width+1 {
			t.Fatalf("parent link %+v overflows navigation %+v", button, nav)
		}
	}
	shot(screen, "composer-parent-navigation")
	screen.Post(func() { parent.title.Set("重新命名的父会话") })
	screen.WaitFor("id:composer-subagent-context >> text:重新命名的父会话", 5*time.Second)
	screen.Press("id:composer-subagent-parent")
	screen.WaitForGone("id:composer-subagent-context", 5*time.Second)
	screen.Post(func() {
		if a.activeID.GetUntracked() != parent.ID || child.draft.GetUntracked() != "整理后的草稿" {
			t.Error("returning to the parent lost the child draft or selected the wrong session")
		}
	})
	screen.Settle()
}
