//go:build !js && !android && !ios

package workbench

// The app's state and the actions the screen calls. Signals hold what the
// views read; pi's events are folded in here, on the UI thread.

import (
	"encoding/json"
	"strings"

	"github.com/nsgo-dev/nsgo/ui/chat"
)

// updateTodos folds a todo tool call into the session's task list: a call
// with the whole list replaces it, and one that creates or marks a single
// item patches the list it leaves.
func (a *app) updateTodos(s *session, toolName string, args json.RawMessage) {
	if s == nil || !isTodoTool(toolName) {
		return
	}
	if items, ok := applyTodoArgs(s.todos.GetUntracked(), args); ok {
		s.todos.Set(items)
	}
}

// updateNestedTool merges a call emitted by a tool into that tool's
// structured child list. Nested calls must not live in liveTools alone:
// message_start for the next assistant reply clears that signal.
func (a *app) updateNestedTool(s *session, parentID string, run toolRun) bool {
	if s == nil || parentID == "" {
		return false
	}
	live := s.liveTools.GetUntracked()
	for i := range live {
		if updateNestedRun(&live[i], parentID, run) {
			s.liveTools.Set(live)
			return true
		}
	}
	found := false
	s.turns.Update(func(ts []turn) []turn {
		for i := len(ts) - 1; i >= 0 && !found; i-- {
			for j := len(ts[i].Steps) - 1; j >= 0 && !found; j-- {
				for k := range ts[i].Steps[j].Tools {
					if updateNestedRun(&ts[i].Steps[j].Tools[k], parentID, run) {
						found = true
						return ts
					}
				}
			}
		}
		return ts
	})
	return found
}

// updateNestedRun finds parentID at any depth, so codemode can call another
// tool that calls a third one without promoting either child to a top-level
// process row.
func updateNestedRun(parent *toolRun, parentID string, run toolRun) bool {
	if parent.CallID == parentID {
		for i := range parent.NestedRuns {
			if parent.NestedRuns[i].CallID == run.CallID {
				parent.NestedRuns[i] = mergeRun(parent.NestedRuns[i], run)
				return true
			}
		}
		parent.NestedRuns = append(parent.NestedRuns, run)
		return true
	}
	for i := range parent.NestedRuns {
		if updateNestedRun(&parent.NestedRuns[i], parentID, run) {
			return true
		}
	}
	return false
}

func (a *app) attachOrphanNested(s *session, parentID string) {
	if s == nil || parentID == "" {
		return
	}
	live := s.liveTools.GetUntracked()
	prefix := parentID + "/"
	var orphans []toolRun
	kept := live[:0]
	for _, run := range live {
		if strings.HasPrefix(run.CallID, prefix) {
			orphans = append(orphans, run)
		} else {
			kept = append(kept, run)
		}
	}
	if len(orphans) == 0 {
		return
	}
	if a.updateTool(s, toolRun{CallID: parentID, NestedRuns: orphans}) {
		s.liveTools.Set(kept)
		return
	}
	// The parent may itself still be waiting for its assistant message. Keep
	// the calls in the live list rather than silently dropping them.
	s.liveTools.Set(append(kept, orphans...))
}

// toolStarted records a tool the moment it runs.
func (a *app) toolStarted(s *session, ev piEvent) {
	run := newToolRun(ev.ToolCallID, ev.ToolName, ev.Args)
	run.Status, run.Start = chat.Running, a.cx.Now()
	if ev.ParentToolCallID != "" {
		if !a.updateNestedTool(s, ev.ParentToolCallID, run) {
			// The parent normally precedes its child. Keep an out-of-order child
			// alive until the parent arrives rather than dropping its result.
			s.liveTools.Update(func(list []toolRun) []toolRun { return append(list, run) })
		}
		return
	}
	a.updateTodos(s, ev.ToolName, ev.Args)
	if !a.updateTool(s, run) {
		s.liveTools.Update(func(list []toolRun) []toolRun { return append(list, run) })
	}
	a.attachOrphanNested(s, ev.ToolCallID)
}

// toolUpdated publishes a tool's partial output.
func (a *app) toolUpdated(s *session, ev piEvent) {
	run := toolRun{CallID: ev.ToolCallID, Name: ev.ToolName, Output: resultText(ev.PartialResult), Status: chat.Running}
	if ev.finishedTool != nil {
		run.Images, run.filePaths = ev.finishedTool.Images, ev.finishedTool.filePaths
	}
	if ev.ParentToolCallID != "" {
		a.updateNestedTool(s, ev.ParentToolCallID, run)
		return
	}
	a.updateTool(s, run)
}

// toolEnded records how a tool finished.
func (a *app) toolEnded(s *session, ev piEvent) {
	var res piToolResult
	_ = json.Unmarshal(ev.Result, &res)
	run := toolRun{CallID: ev.ToolCallID, Name: ev.ToolName, Output: resultText(&res),
		Status: chat.Completed, IsError: ev.IsError, DurationMs: ev.DurationMs}
	run.withDetails(res.Details)
	run.filePaths = toolFileArgs(res.Details)
	if ev.finishedTool != nil {
		run.Images = ev.finishedTool.Images
	}
	if ev.IsError {
		run.Status = chat.Failed
	}
	if ev.ParentToolCallID != "" {
		a.updateNestedTool(s, ev.ParentToolCallID, run)
		return
	}
	a.updateTool(s, run)
	// A tool that answers with the whole plan leaves the list there, which
	// is the newest word even when its calls only patched one item.
	if isTodoTool(ev.ToolName) {
		if plan, ok := todoPlanFromText(resultText(&res)); ok {
			s.todos.Set(plan)
		}
	}
}

// updateTool merges a run into the live list or a committed step.
func (a *app) updateTool(s *session, run toolRun) bool {
	live := s.liveTools.GetUntracked()
	for i, t := range live {
		if t.CallID == run.CallID {
			live[i] = mergeRun(t, run)
			s.liveTools.Set(live)
			return true
		}
	}
	found := false
	s.turns.Update(func(ts []turn) []turn {
		for i := len(ts) - 1; i >= 0 && !found; i-- {
			for j := len(ts[i].Steps) - 1; j >= 0; j-- {
				for k := range ts[i].Steps[j].Tools {
					if ts[i].Steps[j].Tools[k].CallID == run.CallID {
						ts[i].Steps[j].Tools[k] = mergeRun(ts[i].Steps[j].Tools[k], run)
						found = true
						return ts
					}
				}
			}
		}
		return ts
	})
	return found
}

// finishPendingTools closes calls that a stopped/settled backend did not
// send a final update for. A detached task's completed dispatch receipt is
// untouched: its background lifetime is resolved by delegation notices.
func finishPendingTools(t *turn, status chat.Status) {
	for i := range t.Steps {
		for j := range t.Steps[i].Tools {
			run := &t.Steps[i].Tools[j]
			if run.Status == chat.Running || run.Status == chat.Waiting {
				run.Status = status
			}
			for k := range run.NestedRuns {
				if run.NestedRuns[k].Status == chat.Running || run.NestedRuns[k].Status == chat.Waiting {
					run.NestedRuns[k].Status = status
				}
			}
		}
	}
}

// mergeNestedRun keeps a nested call keyed by its protocol id, allowing a
// live result with Ask details to survive the parent's final update.
func mergeNestedRun(parent *toolRun, next toolRun) {
	for i := range parent.NestedRuns {
		if parent.NestedRuns[i].CallID == next.CallID {
			parent.NestedRuns[i] = mergeRun(parent.NestedRuns[i], next)
			return
		}
	}
	parent.NestedRuns = append(parent.NestedRuns, next)
}

// mergeRun keeps what is known and takes what the update brings.
func mergeRun(old, next toolRun) toolRun {
	if next.Name != "" {
		old.Name = next.Name
	}
	if next.Action != "" {
		old.Action = next.Action
	}
	if next.Detail != "" {
		old.Detail = next.Detail
	}
	if next.Invocation != "" {
		old.Invocation = next.Invocation
	}
	if next.Output != "" {
		old.Output = next.Output
	}
	if len(next.Images) > 0 {
		old.Images = next.Images
	}
	if len(next.filePaths) > 0 {
		old.filePaths = appendToolFilePaths(append([]string(nil), old.filePaths...), next.filePaths...)
	}
	if next.Subagent != nil {
		old.Subagent = next.Subagent
	}
	if next.Ask != nil {
		old.Ask = next.Ask
	}
	if next.Diff != "" {
		old.Diff, old.Added, old.Removed = next.Diff, next.Added, next.Removed
	}
	if len(next.Nested) > 0 {
		old.Nested = next.Nested
	}
	for _, nested := range next.NestedRuns {
		mergeNestedRun(&old, nested)
	}
	if !next.Start.IsZero() {
		old.Start = next.Start
	}
	if next.Status != chat.Running || old.Status == chat.Running {
		old.Status = next.Status
	}
	if next.IsError {
		old.IsError = true
		old.Status = chat.Failed
	}
	if next.DurationMs > 0 {
		old.DurationMs = next.DurationMs
	}
	return old
}
