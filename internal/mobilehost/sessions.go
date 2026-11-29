//go:build !js && !android && !ios

package mobilehost

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"example.com/pideck/internal/remotewire"
)

type session struct {
	launchMu             sync.Mutex
	mu                   sync.Mutex
	id, path, cwd, title string
	workspaceRoot        string
	updated              int64
	proc                 *rpcProcess
	running              bool
	failure              string
	ask                  *remotewire.Ask
	askID                string
	partial              json.RawMessage
	offset               int64
	modified             time.Time
	entries              map[string]diskEntry
	order                []string
	leaf                 string
}

type diskEntry struct {
	Type     string          `json:"type"`
	ID       string          `json:"id"`
	ParentID string          `json:"parentId"`
	Cwd      string          `json:"cwd"`
	Name     string          `json:"name"`
	Message  json.RawMessage `json:"message"`
}

func newSession(id, path, cwd string) *session {
	return &session{id: id, path: path, cwd: cwd, workspaceRoot: cwd, title: "pi", updated: time.Now().UnixMilli(), entries: make(map[string]diskEntry)}
}

// initSessionFile seeds only a new app-owned pi v3 session. Passing both --session
// and --session-id is invalid in pi; the existing header supplies the stable ID.
func initSessionFile(path, id, cwd string) error {
	if info, err := os.Lstat(path); err == nil {
		if !info.Mode().IsRegular() {
			return errors.New("session must be a regular file")
		}
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".session-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	header := map[string]any{"type": "session", "version": 3, "id": id, "cwd": cwd, "timestamp": time.Now().UTC().Format(time.RFC3339Nano)}
	if err = json.NewEncoder(file).Encode(header); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(file.Name(), path)
}

func (h *Host) discover() error {
	entries, err := os.ReadDir(filepath.Join(h.cfg.DataDir, "sessions"))
	if err != nil {
		return err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, file := range entries {
		if !file.Type().IsRegular() || !strings.HasSuffix(file.Name(), ".jsonl") {
			continue
		}
		id := strings.TrimSuffix(file.Name(), ".jsonl")
		if validID(id) && h.sessions[id] == nil {
			h.sessions[id] = newSession(id, filepath.Join(h.cfg.DataDir, "sessions", file.Name()), h.cfg.Workspace)
		}
	}
	return nil
}

// refresh reads complete new records only. Branch ancestry comes from pi's
// id/parentId chain rather than treating a branched session as a linear log.
func (s *session) refresh() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	file, err := os.Open(s.path)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if info.Size() == s.offset && info.ModTime().Equal(s.modified) {
		return nil
	}
	if info.Size() < s.offset || info.Size() == s.offset && !info.ModTime().Equal(s.modified) {
		s.offset = 0
		s.entries = make(map[string]diskEntry)
		s.order = nil
		s.leaf = ""
		s.title = "pi"
	}
	if _, err = file.Seek(s.offset, io.SeekStart); err != nil {
		return err
	}
	reader := bufio.NewReaderSize(io.LimitReader(file, 32<<20), 64<<10)
	for {
		line, err := recordLine(reader)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		var entry diskEntry
		if err = json.Unmarshal(line, &entry); err != nil {
			return errors.New("invalid pi session record")
		}
		s.offset += int64(len(line))
		if entry.Type == "session" {
			if entry.Cwd != "" {
				cwd, err := filepath.EvalSymlinks(entry.Cwd)
				if err != nil {
					return err
				}
				rel, err := filepath.Rel(s.workspaceRoot, cwd)
				if err != nil || !filepath.IsLocal(rel) {
					return errors.New("session project is outside the local workspace")
				}
				s.cwd = cwd
			}
			continue
		}
		if entry.ID != "" {
			if _, exists := s.entries[entry.ID]; !exists {
				s.order = append(s.order, entry.ID)
			}
			s.entries[entry.ID] = entry
			s.leaf = entry.ID
		}
		if entry.Type == "session_info" && entry.Name != "" {
			s.title = entry.Name
		}
		if s.title == "pi" && entry.Type == "message" {
			var message struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			}
			if json.Unmarshal(entry.Message, &message) == nil && message.Role == "user" {
				text := []rune(strings.TrimSpace(textContent(message.Content)))
				if len(text) > 64 {
					text = text[:64]
				}
				if len(text) > 0 {
					s.title = string(text)
				}
			}
		}
	}
	s.updated = info.ModTime().UnixMilli()
	s.modified = info.ModTime()
	return nil
}

func recordLine(reader *bufio.Reader) ([]byte, error) {
	var line []byte
	for {
		part, err := reader.ReadSlice('\n')
		if len(line)+len(part) > 8<<20 {
			return nil, errors.New("pi session record exceeds 8 MiB")
		}
		line = append(line, part...)
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		return line, err
	}
}

func (s *session) view() remotewire.Session {
	s.mu.Lock()
	defer s.mu.Unlock()
	status := ""
	if s.proc != nil {
		status = "idle"
	}
	if s.running {
		status = "running"
	}
	if s.ask != nil {
		status = "waiting"
	}
	if s.failure != "" {
		status = "failed"
	}
	return remotewire.Session{ID: s.id, Title: s.title, Updated: s.updated, Status: status, Running: s.running, Ask: s.ask}
}

func (s *session) event(data []byte) {
	var event struct {
		Type    string          `json:"type"`
		ID      string          `json:"id"`
		Method  string          `json:"method"`
		Title   string          `json:"title"`
		Text    string          `json:"text"`
		Message json.RawMessage `json:"message"`
		Options []string        `json:"options"`
	}
	if json.Unmarshal(data, &event) != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.updated = time.Now().UnixMilli()
	switch event.Type {
	case "agent_start":
		s.running = true
		s.failure = ""
	case "agent_settled":
		s.running = false
		s.partial = nil
		s.ask = nil
		s.askID = ""
	case "runtime_process_exit":
		s.running = false
		s.partial = nil
		s.ask = nil
		s.askID = ""
		s.failure = "pi process exited"
	case "message_start", "message_update":
		var m struct {
			Role string `json:"role"`
		}
		if json.Unmarshal(event.Message, &m) == nil && m.Role == "assistant" {
			s.partial = append(json.RawMessage(nil), event.Message...)
		}
	case "message_end":
		s.partial = nil
		var m struct {
			StopReason   string `json:"stopReason"`
			ErrorMessage string `json:"errorMessage"`
		}
		if json.Unmarshal(event.Message, &m) == nil && m.StopReason == "error" {
			s.failure = m.ErrorMessage
		}
	case "extension_ui_request":
		switch event.Method {
		case "confirm", "select", "input", "editor":
			text := rawString(event.Message)
			if text == "" {
				text = event.Text
			}
			s.askID = event.ID
			s.ask = &remotewire.Ask{Method: event.Method, Title: event.Title, Message: text, Options: event.Options}
		}
	}
}

func (s *session) transcript(before int) remotewire.Transcript {
	s.mu.Lock()
	defer s.mu.Unlock()
	chain := make([]diskEntry, 0, len(s.order))
	seen := map[string]bool{}
	for id := s.leaf; id != "" && !seen[id]; {
		seen[id] = true
		entry, ok := s.entries[id]
		if !ok {
			break
		}
		chain = append(chain, entry)
		id = entry.ParentID
	}
	messages := []remotewire.Message{}
	turn := 0
	for i := len(chain) - 1; i >= 0; i-- {
		entry := chain[i]
		if entry.Type != "message" {
			continue
		}
		var raw struct {
			Role     string          `json:"role"`
			Content  json.RawMessage `json:"content"`
			ToolName string          `json:"toolName"`
			IsError  bool            `json:"isError"`
		}
		if json.Unmarshal(entry.Message, &raw) != nil {
			continue
		}
		if raw.Role == "user" {
			turn++
		}
		if before > 0 && turn >= before {
			continue
		}
		text := textContent(raw.Content)
		switch raw.Role {
		case "user", "assistant":
			if text != "" {
				messages = append(messages, remotewire.Message{Role: raw.Role, Text: text, Turn: turn})
			}
		case "toolResult":
			status := "done"
			if raw.IsError {
				status = "error"
			}
			messages = append(messages, remotewire.Message{Role: "tool", Text: raw.ToolName, Turn: turn, Tool: &remotewire.ToolLine{Name: raw.ToolName, Action: raw.ToolName, Status: status, Output: limitText(text, 16<<10)}})
		}
	}
	if before <= 0 && len(s.partial) > 0 {
		var partial struct {
			Content json.RawMessage `json:"content"`
		}
		_ = json.Unmarshal(s.partial, &partial)
		if text := textContent(partial.Content); text != "" {
			messages = append(messages, remotewire.Message{Role: "assistant", Text: text, Turn: turn})
		}
	}
	truncated := false
	for i := range messages {
		if len(messages[i].Text) > 32<<10 {
			messages[i].Text = limitText(messages[i].Text, 32<<10)
			truncated = true
		}
	}
	cut, bytesUsed := len(messages), 0
	for cut > 0 && len(messages)-cut < 120 {
		encoded, _ := json.Marshal(messages[cut-1])
		if bytesUsed+len(encoded) > 2<<20 {
			break
		}
		bytesUsed += len(encoded)
		cut--
	}
	first := 0
	if cut > 0 && cut < len(messages) {
		first = messages[cut].Turn
		if messages[cut-1].Turn == first {
			truncated = true
		}
	}
	messages = messages[cut:]
	return remotewire.Transcript{ID: s.id, Title: s.title, Running: s.running, Messages: messages, Ask: s.ask, Error: s.failure, Before: first, Truncated: truncated}
}

func limitText(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	text = text[:limit]
	for !utf8.ValidString(text) {
		text = text[:len(text)-1]
	}
	return text
}
