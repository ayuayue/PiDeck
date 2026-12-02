//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// One run of work is one group: the thinking and the calls of several
// messages belong together as long as the turn said nothing in between, so
// a long turn reads as a few summaries instead of one per message.
func TestProcessNodesGroupsOneRun(t *testing.T) {
	blocks := func(steps ...string) []processItem {
		var items []processItem
		for _, step := range steps {
			items = append(items, blockItem(step, 0))
		}
		return items
	}
	say := func(step string) processItem { return sayItem(step) }

	cases := []struct {
		name  string
		items []processItem
		// want is the rows a turn shows: "g" for a group, "say" for what it
		// said, "note" for a system note.
		want []string
	}{
		{"three messages, nothing said", blocks("a", "b", "c"), []string{"g"}},
		{"a message said something", []processItem{blockItem("a", 0), say("a"), blockItem("b", 0)}, []string{"g", "say", "g"}},
		{"prose with no call after it", []processItem{blockItem("a", 0), say("a")}, []string{"g", "say"}},
		{"two messages said nothing, then prose", []processItem{blockItem("a", 0), blockItem("b", 0), say("b"), blockItem("b", 1)}, []string{"g", "say", "g"}},
		{"a note ends the run", []processItem{blockItem("a", 0), {id: "s", step: "s", kind: processNote}}, []string{"g", "note"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			nodes := processNodes(c.items)
			got := make([]string, 0, len(nodes))
			for _, n := range nodes {
				switch n.kind {
				case processGroup:
					got = append(got, "g")
				case processProse:
					got = append(got, "say")
				case processNote:
					got = append(got, "note")
				}
			}
			if len(got) != len(c.want) {
				t.Fatalf("rows = %v, want %v", got, c.want)
			}
			for i := range got {
				if got[i] != c.want[i] {
					t.Fatalf("rows = %v, want %v", got, c.want)
				}
			}
			// A group keeps its members in the order pi wrote them.
			for _, n := range nodes {
				if n.kind != processGroup {
					continue
				}
				if len(n.members) == 0 {
					t.Fatal("a group holds no rows")
				}
				if n.id != "g:"+n.members[0].id {
					t.Fatalf("group id = %q, want it keyed by its first row", n.id)
				}
			}
		})
	}
}

// The screen shows one group per run of work: three messages that only
// thought and called tools, with nothing said in between, head one
// summary — not one per message.
func TestTurnProcessGroupsOneRunOnScreen(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	now := time.Now()
	step := func(id string, tools int) turnStep {
		runs := make([]toolRun, 0, tools)
		for range tools {
			runs = append(runs, toolRun{CallID: id + "-call", Name: "read", Action: "读取",
				Detail: "readme.md", Status: chat.Completed, DurationMs: 8})
		}
		return turnStep{ID: id, Thinking: "先看看文件。", Tools: runs, Start: now}
	}
	onNativeUI(t, screen, built, func() {
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{{ID: "run-1", Prompt: "读几个文件", Status: chat.Completed, Model: "fixture/model",
			Start: now.Add(-40 * time.Second), End: now.Add(-10 * time.Second),
			Steps: []turnStep{step("run-1-s0", 2), step("run-1-s1", 2), step("run-1-s2", 2)}, Tools: 6, Final: "读完了"}})
	})
	screen.WaitFor("text:读完了", 5*time.Second)
	screen.Press("text:6 个工具调用")
	screen.WaitFor("text:执行过程 · 6 个工具调用 · 3 次思考", 5*time.Second)
	if got := len(screen.Query("text:执行过程 · 6 个工具调用 · 3 次思考")); got != 1 {
		t.Fatalf("the run heads %d groups, want 1", got)
	}
	if got := len(screen.Query("text:执行过程 · 2 个工具调用")); got != 0 {
		t.Fatalf("a message head a group of its own: %d", got)
	}
	screen.Press("text:执行过程 · 6 个工具调用 · 3 次思考")
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("label:读取 readme.md")) == 6 })
}

// What the turn said in between still splits its process: the prose stands
// between the group before it and the calls that followed.
func TestTurnProcessSplitsAtProse(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	now := time.Now()
	onNativeUI(t, screen, built, func() {
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{{ID: "split-1", Prompt: "做点事", Status: chat.Completed, Model: "fixture/model",
			Start: now.Add(-40 * time.Second), End: now.Add(-10 * time.Second), Tools: 2, Final: "做完了",
			Steps: []turnStep{
				{ID: "split-1-s0", Thinking: "先看看文件。", Start: now,
					Tools: []toolRun{{CallID: "split-1-a", Name: "read", Action: "读取", Detail: "readme.md", Status: chat.Completed}}},
				{ID: "split-1-s1", Text: "我看看另一个文件", Start: now,
					Tools: []toolRun{{CallID: "split-1-b", Name: "read", Action: "读取", Detail: "go.mod", Status: chat.Completed}}},
			}}})
	})
	screen.WaitFor("text:做完了", 5*time.Second)
	screen.Press("text:2 个工具调用")
	screen.WaitFor("text:执行过程 · 1 个工具调用 · 1 次思考", 5*time.Second)
	screen.WaitFor("text:我看看另一个文件", 5*time.Second)
	if got := len(screen.Query(`text:"执行过程 · 1 个工具调用"`)); got != 1 {
		t.Fatalf("the calls after the prose head %d groups, want 1", got)
	}
}

// A turn that is still working keeps its newest group open: only a turn
// that ended, or one that said something in between, folds its own work.
func TestRunningTurnKeepsItsGroupOpen(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	now := time.Now()
	run := turn{ID: "live-1", Prompt: "读文件", Status: chat.Running, Model: "fixture/model", Start: now, Tools: 2,
		Steps: []turnStep{{ID: "live-1-s0", Thinking: "先看看文件。", Text: "看过一部分", Start: now,
			Tools: []toolRun{{CallID: "live-1-a", Name: "read", Action: "读取", Detail: "readme.md", Status: chat.Completed}}}}}
	onNativeUI(t, screen, built, func() {
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{run})
		sess.runningSig.Set(true)
	})
	// The turn is running, so its newest group — the calls after the prose it
	// said — opens by itself; the group it moved past stays closed.
	screen.WaitFor("text:执行过程 · 1 个工具调用", 5*time.Second)
	screen.WaitFor("label:读取 readme.md", 5*time.Second)
	if got := len(screen.Query("text:执行过程 · 1 次思考")); got != 1 {
		t.Fatalf("the group it moved past is not headed with its thinking: %d", got)
	}

	// Once it ends with an answer, the group it was working in folds too.
	onNativeUI(t, screen, built, func() {
		settled := run
		settled.Status = chat.Completed
		settled.Final = "读完了"
		settled.End = now.Add(time.Second)
		sess.turns.Set([]turn{settled})
		sess.runningSig.Set(false)
	})
	screen.WaitForGone("label:读取 readme.md", 5*time.Second)
	screen.WaitFor("text:读完了", 5*time.Second)
}

func TestRunningProcessGroupShowsNewToolMessages(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	var current turn
	onNativeUI(t, screen, built, func() {
		now := built.cx.Now()
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		current = turn{ID: "growing", Prompt: "读文件", Start: now, Status: chat.Running}
		current.Steps = []turnStep{{ID: stepID(&current, 0), Tools: []toolRun{
			{Name: "read", CallID: "first", Action: "读取", Detail: "first.md", Status: chat.Completed},
		}}}
		current.Msgs = 1
		sess.turns.Set([]turn{current})
		sess.runningSig.Set(true)
	})
	screen.WaitFor("label:读取 first.md", 5*time.Second)
	onNativeUI(t, screen, built, func() {
		current.Steps = append(current.Steps, turnStep{ID: stepID(&current, 1), Tools: []toolRun{
			{Name: "read", CallID: "second", Action: "读取", Detail: "second.md", Status: chat.Completed},
		}})
		current.Msgs = 2
		sess.turns.Set([]turn{current})
		sess.liveTools.Set([]toolRun{
			{Name: "read", CallID: "third", Action: "读取", Detail: "third.md", Status: chat.Running},
		})
	})
	screen.WaitFor("text:执行过程 · 3 个工具调用", 5*time.Second)
	screen.WaitFor("label:读取 second.md", 5*time.Second)
	screen.WaitFor("label:读取 third.md", 5*time.Second)
	screen.WaitFor(`text:"正在读取文件 third.md"`, 5*time.Second)
}

// An open group reads in a window of its own: many calls do not push the
// answer below it out of sight.
func TestProcessGroupBodyIsBounded(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	now := time.Now()
	runs := make([]toolRun, 0, 40)
	for i := range 40 {
		runs = append(runs, toolRun{CallID: fmt.Sprintf("many-%d", i), Name: "read", Action: "读取",
			Detail: fmt.Sprintf("file-%d.md", i), Status: chat.Completed})
	}
	onNativeUI(t, screen, built, func() {
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{{ID: "many-1", Prompt: "读很多文件", Status: chat.Completed, Model: "fixture/model",
			Start: now.Add(-time.Minute), End: now, Tools: len(runs), Final: "都读完了",
			Steps: []turnStep{{ID: "many-1-s0", Thinking: "一次读完。", Tools: runs, Start: now}}}})
	})
	screen.WaitFor("text:都读完了", 5*time.Second)
	screen.Press("text:40 个工具调用")
	screen.WaitFor("text:执行过程 · 40 个工具调用 · 1 次思考", 5*time.Second)
	screen.Press("text:执行过程 · 40 个工具调用 · 1 次思考")
	scrollProcessToEnd(t, screen)
	screen.WaitFor("label:读取 file-39.md", 5*time.Second)
	// The rows live in a scroll view the window bounds, so the calls a group
	// holds cannot push the answer below them out of sight.
	body := screen.Query("id:process-body")
	if len(body) != 1 {
		t.Fatalf("open groups on screen = %d, want 1", len(body))
	}
	if h := body[0].Frame.Size.Height; h <= 0 || h > 640 {
		t.Fatalf("the open group is %v tall, want between 0 and 640", h)
	}
}

// A group long enough to scroll follows its rows while the turn works in
// it: the newest call stays in sight instead of the body sitting at its
// top, and a row added later comes into view too.
func TestLiveGroupBodyFollowsItsNewestRow(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	now := time.Now()
	liveTurn := func(count int) turn {
		runs := make([]toolRun, 0, count)
		for i := range count {
			runs = append(runs, toolRun{CallID: fmt.Sprintf("follow-%d", i), Name: "read", Action: "读取",
				Detail: fmt.Sprintf("file-%d.md", i), Status: chat.Completed})
		}
		return turn{ID: "follow-1", Prompt: "读很多文件", Status: chat.Running, Model: "fixture/model", Start: now, Tools: count,
			Steps: []turnStep{{ID: "follow-1-s0", Thinking: "一次读完。", Tools: runs, Start: now}}}
	}
	// atEnd says the body shows the end of rows taller than its window.
	atEnd := func() bool {
		body := screen.Query("id:process-body")
		if len(body) != 1 {
			return false
		}
		v := body[0]
		return v.Content.Height > v.Frame.Size.Height &&
			v.Offset.Y+v.Frame.Size.Height >= v.Content.Height-2
	}
	where := func() string {
		body := screen.Query("id:process-body")
		if len(body) != 1 {
			return fmt.Sprintf("open bodies = %d, want 1", len(body))
		}
		v := body[0]
		return fmt.Sprintf("offset %v, window %v, content %v", v.Offset.Y, v.Frame.Size.Height, v.Content.Height)
	}
	onNativeUI(t, screen, built, func() {
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{liveTurn(40)})
		sess.runningSig.Set(true)
	})
	screen.WaitFor("label:读取 file-39.md", 5*time.Second)
	screen.WaitUntil(5*time.Second, atEnd)
	if !atEnd() {
		t.Fatalf("the running group does not show its newest row: %s", where())
	}

	// The turn keeps calling: the rows it adds come into view as well.
	onNativeUI(t, screen, built, func() { sess.turns.Set([]turn{liveTurn(60)}) })
	screen.WaitFor("label:读取 file-59.md", 5*time.Second)
	screen.WaitUntil(5*time.Second, atEnd)
	if !atEnd() {
		t.Fatalf("the rows a running turn added did not come into view: %s", where())
	}

	// A reader who scrolled back up keeps their place: the rows that arrive
	// after do not pull the window down to the end.
	screen.Scroll("id:process-body", core.Points(-400))
	screen.WaitUntil(5*time.Second, func() bool {
		body := screen.Query("id:process-body")
		return len(body) == 1 && body[0].Offset.Y > 0 && !atEnd()
	})
	held := screen.Query("id:process-body")
	if len(held) != 1 {
		t.Fatalf("open bodies = %d, want 1", len(held))
	}
	readAt := held[0].Offset.Y
	onNativeUI(t, screen, built, func() { sess.turns.Set([]turn{liveTurn(80)}) })
	// The new tail is offscreen while the reader stays earlier in the group.
	screen.WaitFor("text:执行过程 · 80 个工具调用 · 1 次思考", 5*time.Second)
	if body := screen.Query("id:process-body"); len(body) != 1 {
		t.Fatalf("open bodies = %d, want 1", len(body))
	} else if d := body[0].Offset.Y - readAt; d > 1 || d < -1 {
		t.Fatalf("a row added while the reader is above the end moved the body from %v: %s", readAt, where())
	}

	// Back at the end, it follows again.
	scrollProcessToEnd(t, screen)
	screen.WaitUntil(5*time.Second, atEnd)
	onNativeUI(t, screen, built, func() { sess.turns.Set([]turn{liveTurn(100)}) })
	screen.WaitFor("label:读取 file-99.md", 5*time.Second)
	screen.WaitUntil(5*time.Second, atEnd)
	if !atEnd() {
		t.Fatalf("the body stopped following after the reader returned to the end: %s", where())
	}
}

// The header of the newest group says what the turn is doing now, not only
// how much it did: a call that runs is named, and a thought being written
// says so instead.
func TestProcessHeaderSaysWhatRunsNow(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	now := time.Now()
	run := turn{ID: "now-1", Prompt: "读文件", Status: chat.Running, Model: "fixture/model", Start: now, Tools: 1,
		Msgs: 1, Steps: []turnStep{{ID: "now-1-s0", Start: now,
			Tools: []toolRun{{CallID: "now-1-a", Name: "read", Action: "读取", Detail: "readme.md", Status: chat.Running}}}}}
	onNativeUI(t, screen, built, func() {
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{run})
		sess.runningSig.Set(true)
	})
	screen.WaitFor(`text:"正在读取文件 readme.md"`, 5*time.Second)

	// The call finished and pi is thinking again: the same header follows.
	onNativeUI(t, screen, built, func() {
		next := run
		next.Steps = []turnStep{{ID: "now-1-s0", Start: now,
			Tools: []toolRun{{CallID: "now-1-a", Name: "read", Action: "读取", Detail: "readme.md", Status: chat.Completed}}}}
		sess.turns.Set([]turn{next})
		sess.streamThinking.Set("再想想。")
	})
	screen.WaitFor(`text:"正在思考"`, 5*time.Second)
	if screen.Exists(`text:"正在读取文件 readme.md"`) {
		t.Fatal("a finished call is still reported as running")
	}

	// Once it answered and ended, the counts stand alone again.
	onNativeUI(t, screen, built, func() {
		done := run
		done.Status = chat.Completed
		done.Final = "读完了"
		done.End = now.Add(time.Second)
		done.Steps = []turnStep{{ID: "now-1-s0", Start: now,
			Tools: []toolRun{{CallID: "now-1-a", Name: "read", Action: "读取", Detail: "readme.md", Status: chat.Completed}}},
			{ID: stepID(&done, done.Msgs), Thinking: "再想想。", Start: now}}
		sess.streamThinking.Set("")
		sess.turns.Set([]turn{done})
		sess.runningSig.Set(false)
	})
	screen.WaitForGone(`text:"正在思考"`, 5*time.Second)
	// The finished turn folds its work behind its summary row; opening it
	// shows the group with its counts and nothing running.
	screen.WaitFor("id:turn-fold", 5*time.Second)
	screen.Press("id:turn-fold")
	screen.WaitFor("text:执行过程 · 1 个工具调用 · 1 次思考", 5*time.Second)
}

// A call that runs says how long it has been running, and the figure keeps
// counting while the row is in sight: the row reads the app's clock each
// time it paints instead of the moment it was built.
func TestRunningToolCountsItsTime(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	var started time.Time
	onNativeUI(t, screen, built, func() {
		now := built.cx.Now()
		started = now.Add(-65 * time.Second)
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{{ID: "clock-1", Prompt: "跑测试", Status: chat.Running, Model: "fixture/model",
			Start: now, Tools: 1, Steps: []turnStep{{ID: "clock-1-s0", Start: now,
				Tools: []toolRun{{CallID: "clock-1-a", Name: "bash", Action: "运行", Detail: "go test ./internal/workbench",
					Status: chat.Running, Start: started}}}}}})
		sess.runningSig.Set(true)
		built.clock.Set(started.Add(65 * time.Second))
	})
	screen.WaitFor(`text:"1m05s"`, 5*time.Second)

	// A second later the row says so, without being rebuilt.
	onNativeUI(t, screen, built, func() { built.clock.Set(started.Add(66 * time.Second)) })
	screen.WaitForGone(`text:"1m05s"`, 5*time.Second)
	screen.WaitFor(`text:"1m06s"`, 5*time.Second)

	// Once it ends, the row keeps the time pi reported rather than counting.
	onNativeUI(t, screen, built, func() {
		sess.turns.Update(func(ts []turn) []turn {
			ts[0].Steps[0].Tools[0].Status = chat.Completed
			ts[0].Steps[0].Tools[0].DurationMs = 4200
			return ts
		})
	})
	screen.WaitFor(`text:"4.2s"`, 5*time.Second)
}

// A thought and the calls beside it draw on one grid: their words start on
// the same vertical line, their times end in the same column, and their rows
// keep one pitch, so a run of work reads as a block instead of rows that step
// in and out.
func TestProcessRowsShareOneColumn(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	now := time.Now()
	onNativeUI(t, screen, built, func() {
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{{ID: "grid-1", Prompt: "读文件", Status: chat.Completed, Model: "fixture/model",
			Start: now.Add(-time.Minute), End: now, Tools: 2, Final: "读完了",
			Steps: []turnStep{{ID: "grid-1-s0", Thinking: "先看看文件。", Start: now, Think: 1500 * time.Millisecond, Tools: []toolRun{
				{CallID: "grid-1-a", Name: "read", Action: "读取", Detail: "readme.md", Status: chat.Completed, DurationMs: 8},
				{CallID: "grid-1-b", Name: "bash", Action: "运行", Detail: "go vet ./internal/viewkit", Status: chat.Completed, DurationMs: 4200}}}}}})
	})
	screen.WaitFor("text:读完了", 5*time.Second)
	screen.Press("text:2 个工具调用")
	screen.Press("text:执行过程 · 2 个工具调用 · 1 次思考")
	screen.WaitFor(`text:"思考"`, 5*time.Second)

	thought := screen.Find(`text:"思考"`).Bounds()
	read := screen.Find(`text:"读取"`).Bounds()
	run := screen.Find(`text:"运行"`).Bounds()
	for _, got := range []core.Points{read.Origin.X, run.Origin.X} {
		if d := float64(got - thought.Origin.X); d > 0.5 || d < -0.5 {
			t.Fatalf("a thought starts at %.1f and a call's verb at %.1f; want one line", thought.Origin.X, got)
		}
	}
	// A thought says how long it spent before it acted, in the same column a
	// call's own time fills.
	if n := len(screen.Query(`text:"1.5s"`)); n != 1 {
		t.Fatalf("the thought's time shows %d times; want 1", n)
	}
	thoughtTime := screen.Find(`text:"1.5s"`).Bounds()
	if thoughtTime.Origin.X <= right(thought) {
		t.Fatalf("the thought's time starts at %.1f, at or before its verb, which ends at %.1f", thoughtTime.Origin.X, right(thought))
	}
	// The times follow their verbs and hold one column, so the details after
	// them start on one line down the block.
	quick, slow := screen.Find(`text:"8ms"`).Bounds(), screen.Find(`text:"4.2s"`).Bounds()
	if quick.Origin.X <= right(read) {
		t.Fatalf("the time starts at %.1f, at or before its verb, which ends at %.1f", quick.Origin.X, right(read))
	}
	if d := float64(quick.Origin.X - slow.Origin.X); d > 0.5 || d < -0.5 {
		t.Fatalf("the times start at %.1f and %.1f; want one column", quick.Origin.X, slow.Origin.X)
	}
	file := screen.Find(`text:"readme.md"`).Bounds()
	cmd := screen.Find(`text:"go vet ./internal/viewkit"`).Bounds()
	if d := float64(file.Origin.X - cmd.Origin.X); d > 0.5 || d < -0.5 {
		t.Fatalf("the details start at %.1f and %.1f; want one column", file.Origin.X, cmd.Origin.X)
	}
	if right(slow) >= file.Origin.X {
		t.Fatalf("the time ends at %.1f, at or past the detail at %.1f", right(slow), file.Origin.X)
	}
	// The rows keep one pitch down the block.
	if first, second := read.Origin.Y-thought.Origin.Y, run.Origin.Y-read.Origin.Y; math.Abs(float64(first-second)) > 0.5 {
		t.Fatalf("the rows step %.1f then %.1f apart; want one pitch", first, second)
	}
}

// A running turn says whether it is waiting for the model or doing a
// concrete tool call; the generic "working" label is not enough to debug a
// long pause.
func TestTurnWorkingRowNamesCurrentActivity(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	now := time.Now()
	onNativeUI(t, screen, built, func() {
		sess.loaded.Set(true)
		sess.readySig.Set(true)
		sess.turns.Set([]turn{{ID: "activity-row", Prompt: "继续", Status: chat.Running, Start: now}})
		sess.runningSig.Set(true)
		sess.phase.Set(phaseLaunching)
	})
	waitTurnActivity(t, screen, "正在启动 pi…")

	onNativeUI(t, screen, built, func() {
		sess.phase.Set(phaseIdle)
		sess.status.Set(statusRunning)
		sess.turns.Set([]turn{{ID: "activity-row", Prompt: "继续", Status: chat.Running, Start: now,
			Steps: []turnStep{{ID: "activity-step", Thinking: "已经想过了", Tools: []toolRun{{CallID: "activity-tool", Name: "read",
				Action: "读取", Detail: "readme.md", Status: chat.Running, Start: now}}}}}})
	})
	waitTurnActivity(t, screen, "正在读取文件 readme.md")

	onNativeUI(t, screen, built, func() {
		sess.turns.Update(func(turns []turn) []turn {
			turns[0].Steps[0].Tools[0].Status = chat.Completed
			return turns
		})
	})
	waitTurnActivity(t, screen, "等待回复…")

	onNativeUI(t, screen, built, func() { sess.streamText.Set("回复开始了") })
	waitTurnActivity(t, screen, "正在接收回复…")
}

func TestFirstSendShowsStateSettingsHistoryAndPrompt(t *testing.T) {
	built, screen, initial := startNativeSurfaceApp(t)
	var sess *session
	stateReady := make(chan struct{})
	settingsReady := make(chan struct{})
	historyReady := make(chan struct{})
	promptAccepted := make(chan struct{})
	done := make(chan struct{})
	c := modelOptionsRPCFixture(t, func(cmd map[string]any) (any, error) {
		wait := func(gate <-chan struct{}) {
			select {
			case <-gate:
			case <-done:
			}
		}
		switch cmd["type"] {
		case "get_state":
			wait(stateReady)
			return map[string]any{"messageCount": 2, "thinkingLevel": "high"}, nil
		case "set_thinking_level":
			wait(settingsReady)
		case "get_messages":
			wait(historyReady)
			return map[string]any{"messages": []piMessage{
				{Role: "user", Content: json.RawMessage(`"历史提问"`)},
				{Role: "assistant", Content: json.RawMessage(`[{"type":"text","text":"历史回复"}]`)},
			}}, nil
		case "prompt":
			wait(promptAccepted)
		}
		return nil, nil
	})
	t.Cleanup(func() { close(done) })
	onNativeUI(t, screen, built, func() {
		built.env.Set(envInfo{Probed: true})
		ws := built.workspaceFor(initial.Target, initial.WS)
		built.cfg.TrustedProjects = append(built.cfg.TrustedProjects, trustKey(ws))
		sess = built.makeSession(sessionMeta{ID: "restored-chat", Cwd: ws.Path, Title: "历史会话"}, ws.Target)
		built.tabs.Set([]string{sess.ID})
		built.activeID.Set(sess.ID)
		sess.warmPi = &warmPi{C: c}
		sess.loaded.Set(true)
		sess.thinking.Set("high")
		sess.modelSelection.thinking = true
		built.submitTurn(sess, "历史会话里的第一条新消息", nil, false)
	})
	waitTurnActivity(t, screen, "正在读取会话状态…")
	close(stateReady)
	waitTurnActivity(t, screen, "正在应用会话设置…")
	close(settingsReady)
	waitTurnActivity(t, screen, "正在读取历史会话…")
	onNativeUI(t, screen, built, func() { built.historyReady(sess) })
	waitTurnActivity(t, screen, "正在读取历史会话…")
	close(historyReady)
	waitTurnActivity(t, screen, "正在发送消息…")
	screen.WaitFor("text:历史回复", 5*time.Second)
	close(promptAccepted)
	waitTurnActivity(t, screen, "等待回复…")
}

func waitTurnActivity(t *testing.T, screen *nsgotest.App, want string) {
	t.Helper()
	screen.WaitUntil(5*time.Second, func() bool {
		row := screen.Find("id:turn-activity")
		return row != nil && strings.HasPrefix(row.Text, want+" · ")
	})
}

func right(b core.Bounds) core.Points { return b.Origin.X + b.Size.Width }
