//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"

	"github.com/nsgo-dev/nsgo/ui/chat"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/sessionimport"
)

// loadNativeTranscript previews a discovered transcript without starting
// its agent. The provider remains responsible for restoring the context.
func (a *app) loadNativeTranscript(s *session, ref nativeAgentSession) {
	s.historyGeneration++
	generation := s.historyGeneration
	s.historyLoading = true
	s.loaded.Set(false)
	go func() {
		history, err := readNativeTranscript(ref.source, ref.path)
		a.cx.Post(func() {
			if generation != s.historyGeneration || a.byID[s.ID] != s || s.deleting {
				return
			}
			s.historyLoading = false
			s.loaded.Set(true)
			if len(history) > 0 {
				a.publishNativeHistory(s, history)
			} else if s.nativeHistoryOnly() {
				if err == nil {
					err = fmt.Errorf("%s", apptext.T("无法读取会话文件"))
				}
				s.notice.Set(err.Error())
			} else if a.activeID.GetUntracked() == s.ID {
				a.resumeACPSession(s)
			}
		})
	}()
}

func readNativeTranscript(key, path string) ([]turn, error) {
	source := sessionimport.SourceByKey(key)
	if source == nil {
		return nil, fmt.Errorf("%s", apptext.T("无法读取会话文件"))
	}
	if key != "zcode" && key != "opencode" {
		// The readers stream the input but retain parsed messages.
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() {
			return nil, fmt.Errorf("%s", apptext.T("无法读取会话文件"))
		}
		if info.Size() > 16<<20 {
			return nil, fmt.Errorf("%s", apptext.T("会话文件过大，无法预览。"))
		}
	}
	data, err := source.Read(path)
	if err != nil {
		return nil, err
	}
	return turnsFromNativeMessages(data.Messages), nil
}

func turnsFromNativeMessages(messages []sessionimport.Message) []turn {
	msgs := make([]piMessage, 0, len(messages))
	for _, message := range messages {
		msg := piMessage{Role: message.Role, Timestamp: message.Timestamp.UnixMilli(),
			Model: message.Model, Provider: message.Provider, StopReason: message.StopReason,
			ToolCallID: message.ToolCallID, ToolName: message.ToolName, IsError: message.IsError}
		var blocks []piContent
		for _, b := range message.Blocks {
			blocks = append(blocks, piContent{Type: b.Kind, Text: b.Text, Thinking: b.Thinking,
				ID: b.ID, Name: b.Name, Arguments: b.Arguments, Data: b.Data, MimeType: b.MimeType})
		}
		if message.Text != "" && len(blocks) == 0 {
			blocks = append(blocks, piContent{Type: "text", Text: message.Text})
		}
		msg.Content, _ = json.Marshal(blocks)
		if usage := message.Usage; usage != nil {
			msg.Usage = &piUsage{Input: usage.Input, Output: usage.Output, CacheRead: usage.CacheRead,
				CacheWrite: usage.CacheWrite, Total: usage.Input + usage.Output + usage.CacheRead + usage.CacheWrite}
		}
		msgs = append(msgs, msg)
	}
	return turnsFromMessages(msgs)
}

func (a *app) publishNativeHistory(s *session, history []turn) {
	// A first prompt can be waiting for the resume request. Keep the local
	// pending turn after the provider's history so it is sent only once.
	if pending := s.pendingPrompt; pending != nil {
		if turns := s.turns.GetUntracked(); len(turns) > 0 && turns[len(turns)-1].ID == pending.turnID {
			history = append(history, turns[len(turns)-1])
		}
	}
	s.turns.Set(history)
	s.conversation.JumpToLatest()
	a.saveACPArchive(s)
}

func (c *acpClient) loadNativeSession(sid, cwd string, hooks acpHooks) (acpModeState, []turn, error) {
	// The reader invokes the hook in wire order. session/load finishes
	// after sending its replay, before any prompt uses the connection.
	replay := &acpHistoryReplay{sid: sid}
	replaying := hooks
	replaying.update = func(update acpUpdate) {
		if !replay.accept(update) && hooks.update != nil {
			hooks.update(update)
		}
	}
	c.setHooks(replaying)
	state, err := c.loadSession(sid, cwd)
	c.setHooks(hooks)
	return state, replay.finish(), err
}

// acpHistoryReplay retains the recent, bounded transcript delivered by
// session/load. Its data never participates in the running turn.
type acpHistoryReplay struct {
	sid     string
	mu      sync.Mutex
	turns   []turn
	current turn
	last    string
	seq     int
	bytes   int
	sizes   []int
	total   int
	closed  bool
}

func (r *acpHistoryReplay) accept(u acpUpdate) bool {
	switch u.Kind {
	case "user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update":
	default:
		return false
	}
	if u.SessionID != r.sid {
		return true
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return true
	}
	if u.Kind == "user_message_chunk" && r.last != u.Kind {
		r.flush()
	}
	r.last = u.Kind
	const turnLimit = 512 << 10
	textCost := len(u.Text) + len(u.RawInput) + len(u.Patch) + len(u.Title) + 128
	if textCost > turnLimit-r.bytes {
		if r.current.ID != "" && r.current.Noticed == "" {
			r.current.Noticed = apptext.T("部分历史内容过长，已省略。")
		}
		return true
	}
	if r.current.ID == "" {
		r.current = turn{ID: fmt.Sprintf("acp-history-%d", r.seq), Status: chat.Completed}
		r.seq++
	}
	r.bytes += textCost
	switch u.Kind {
	case "user_message_chunk":
		r.current.Prompt += u.Text
	case "agent_message_chunk", "agent_thought_chunk":
		if len(r.current.Steps) == 0 {
			r.addStep()
		}
		step := &r.current.Steps[len(r.current.Steps)-1]
		if u.Kind == "agent_message_chunk" {
			if step.Text == "" {
				step.TextAt = len(step.Tools)
			}
			step.Text += u.Text
		} else {
			step.Thinking += u.Text
		}
	case "tool_call", "tool_call_update":
		r.addTool(u)
	}
	return true
}

func (r *acpHistoryReplay) addStep() {
	r.current.Steps = append(r.current.Steps, turnStep{ID: fmt.Sprintf("%s-s%d", r.current.ID, len(r.current.Steps))})
}

func (r *acpHistoryReplay) addTool(u acpUpdate) {
	if u.ToolID == "" {
		return
	}
	status := chat.Completed
	switch u.Status {
	case "failed", "error":
		status = chat.Failed
	case "cancelled":
		status = chat.Cancelled
	}
	run := acpToolRun(u, status)
	if u.Kind == "tool_call_update" {
		for i := range r.current.Steps {
			for j, previous := range r.current.Steps[i].Tools {
				if previous.CallID == u.ToolID {
					r.current.Steps[i].Tools[j] = mergeRun(previous, run)
					return
				}
			}
		}
	}
	if len(r.current.Steps) == 0 || r.current.Steps[len(r.current.Steps)-1].Text != "" {
		r.addStep()
	}
	step := &r.current.Steps[len(r.current.Steps)-1]
	step.Tools = append(step.Tools, run)
	r.current.Tools++
}

func (r *acpHistoryReplay) flush() {
	if strings.TrimSpace(r.current.Prompt) != "" || len(r.current.Steps) > 0 {
		for i := len(r.current.Steps) - 1; i >= 0; i-- {
			if text := r.current.Steps[i].Text; text != "" {
				r.current.Final = text
				break
			}
		}
		r.turns = append(r.turns, r.current)
		r.sizes = append(r.sizes, r.bytes)
		r.total += r.bytes
		for len(r.turns) > acpArchiveTurns || r.total > acpArchiveBytes/2 {
			r.total -= r.sizes[0]
			r.turns[0] = turn{}
			r.turns = r.turns[1:]
			r.sizes = r.sizes[1:]
		}
	}
	r.current, r.bytes = turn{}, 0
}

func (r *acpHistoryReplay) finish() []turn {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	r.flush()
	return r.turns
}
