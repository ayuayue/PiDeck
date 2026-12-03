//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"strings"
)

type codexItem struct {
	Type      string          `json:"type"`
	ID        string          `json:"id"`
	Text      string          `json:"text"`
	Summary   []string        `json:"summary"`
	Command   string          `json:"command"`
	Output    string          `json:"aggregatedOutput"`
	Server    string          `json:"server"`
	Tool      string          `json:"tool"`
	Arguments json.RawMessage `json:"arguments"`
	Status    string          `json:"status"`
	Content   json.RawMessage `json:"content"`
	Changes   []struct {
		Path string `json:"path"`
		Diff string `json:"diff"`
	} `json:"changes"`
}

// dispatch projects native notifications before a completion wakes the caller.
// Responses to our integer request IDs still use the shared RPC reader.
func (x *codexSession) dispatch(c *acpClient, line []byte) bool {
	var frame struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params json.RawMessage `json:"params"`
	}
	if json.Unmarshal(line, &frame) != nil || frame.Method == "" {
		return false
	}
	var event struct {
		ThreadID string    `json:"threadId"`
		TurnID   string    `json:"turnId"`
		ItemID   string    `json:"itemId"`
		Delta    string    `json:"delta"`
		Command  string    `json:"command"`
		Reason   string    `json:"reason"`
		Item     codexItem `json:"item"`
		Turn     codexTurn `json:"turn"`
		Usage    struct {
			Total              struct{ TotalTokens int } `json:"total"`
			ModelContextWindow int                       `json:"modelContextWindow"`
		} `json:"tokenUsage"`
	}
	_ = json.Unmarshal(frame.Params, &event)
	x.mu.Lock()
	active := x.active
	thread := x.thread
	if len(frame.ID) != 0 && string(frame.ID) != "null" {
		valid := active != nil && thread == event.ThreadID && (active.id == "" || event.TurnID == active.id)
		x.mu.Unlock()
		c.codexServerRequest(frame.ID, frame.Method, event.ThreadID, event.ItemID, firstNonEmpty(event.Command, event.Reason), valid)
		return true
	}
	if active == nil || event.ThreadID != thread {
		x.mu.Unlock()
		return true
	}
	turnID := firstNonEmpty(event.TurnID, event.Turn.ID)
	if active.id == "" && frame.Method == "turn/started" {
		active.id = turnID
	}
	if turnID != "" && active.id != "" && active.id != turnID {
		x.mu.Unlock()
		return true
	}
	update := acpUpdate{SessionID: thread}
	switch frame.Method {
	case "item/agentMessage/delta", "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
		update.Kind, update.Text = "agent_thought_chunk", event.Delta
		if frame.Method == "item/agentMessage/delta" {
			active.textItems[event.ItemID] = true
			update.Kind = "agent_message_chunk"
		}
	case "item/started", "item/completed":
		if event.Item.Type == "agentMessage" && frame.Method == "item/completed" && !active.textItems[event.Item.ID] {
			update.Kind, update.Text = "agent_message_chunk", event.Item.Text
		} else {
			update = codexToolUpdate(thread, event.Item, frame.Method == "item/completed")
		}
	case "thread/tokenUsage/updated":
		update.Kind = "usage_update"
		update.UsageUsed, update.UsageSize = event.Usage.Total.TotalTokens, event.Usage.ModelContextWindow
	}
	x.mu.Unlock()
	c.emitCodexUpdate(update)
	if frame.Method == "turn/completed" && turnID != "" {
		select {
		case active.finished <- event.Turn:
		default:
		}
	}
	return true
}

func (c *acpClient) emitCodexUpdate(update acpUpdate) {
	if hook := c.callbacks().update; hook != nil && update.Kind != "" {
		hook(update)
	}
}

func codexToolUpdate(thread string, item codexItem, completed bool) acpUpdate {
	u := acpUpdate{SessionID: thread, Kind: "tool_call", ToolID: item.ID, RawInput: item.Arguments}
	switch item.Type {
	case "commandExecution":
		u.ToolKind, u.ToolName, u.Title = "execute", "commandExecution", item.Command
		if item.Output != "" {
			u.Text = item.Output
		}
	case "fileChange":
		u.ToolKind, u.ToolName, u.Title = "edit", "fileChange", "File changes"
		var patches []string
		for _, change := range item.Changes {
			u.Locations = append(u.Locations, change.Path)
			if change.Diff != "" {
				patches = append(patches, change.Diff)
			}
		}
		u.Patch = strings.Join(patches, "\n")
	case "mcpToolCall", "dynamicToolCall":
		u.ToolName, u.Title = item.Tool, item.Tool
		if item.Server != "" {
			u.Title = item.Server + " · " + item.Tool
		}
	default:
		return acpUpdate{}
	}
	if completed {
		u.Kind, u.Status = "tool_call_update", "completed"
		if item.Status == "failed" || item.Status == "declined" {
			u.Status = "failed"
		}
	}
	return u
}

func (c *acpClient) codexHistoryItem(sid string, item codexItem) {
	u := acpUpdate{SessionID: sid}
	switch item.Type {
	case "userMessage":
		var text []string
		var content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		}
		if json.Unmarshal(item.Content, &content) != nil {
			return
		}
		for _, part := range content {
			if part.Type == "text" {
				text = append(text, part.Text)
			}
		}
		u.Kind, u.Text = "user_message_chunk", strings.Join(text, "\n")
	case "agentMessage":
		u.Kind, u.Text = "agent_message_chunk", item.Text
	case "reasoning":
		u.Kind, u.Text = "agent_thought_chunk", strings.Join(item.Summary, "\n")
	default:
		u = codexToolUpdate(sid, item, true)
	}
	c.emitCodexUpdate(u)
}

func (c *acpClient) codexServerRequest(id json.RawMessage, method, sid, item, title string, current bool) {
	if method != "item/commandExecution/requestApproval" && method != "item/fileChange/requestApproval" {
		go func() {
			_ = c.write(map[string]any{"id": id, "error": map[string]any{"code": -32601, "message": "Client does not support " + method}})
		}()
		return
	}
	c.mu.Lock()
	c.seq++
	seq := c.seq
	c.mu.Unlock()
	go func() {
		choice := "cancel"
		if permission := c.callbacks().permission; current && permission != nil {
			req := acpPermission{ID: seq, SessionID: sid, ToolID: item, Title: firstNonEmpty(title, fmt.Sprintf("%s · %s", method, item)), Done: c.done,
				Options: []acpPermissionOption{
					{ID: "accept", Name: "Allow once", Kind: "allow_once"},
					{ID: "decline", Name: "Reject", Kind: "reject_once"},
				}}
			if answer := permission(req); answer == "accept" || answer == "decline" {
				choice = answer
			}
		}
		_ = c.write(map[string]any{"id": id, "result": map[string]string{"decision": choice}})
	}()
}
