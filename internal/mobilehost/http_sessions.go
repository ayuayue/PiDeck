//go:build !js && !android && !ios

package mobilehost

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"example.com/pideck/internal/remotewire"
)

func promptImages(value any) ([]map[string]string, error) {
	list, ok := value.([]any)
	if !ok || len(list) > 8 {
		return nil, errors.New("expected at most eight prompt images")
	}
	out := make([]map[string]string, 0, len(list))
	for _, raw := range list {
		image, ok := raw.(map[string]any)
		if !ok {
			return nil, errors.New("invalid prompt image")
		}
		mime, _ := image["mime"].(string)
		data, _ := image["data"].(string)
		switch mime {
		case "image/png", "image/jpeg", "image/gif", "image/webp":
		default:
			return nil, errors.New("unsupported prompt image type")
		}
		decoded, err := base64.StdEncoding.DecodeString(data)
		if err != nil || len(decoded) == 0 || len(decoded) > 3<<20 {
			return nil, errors.New("invalid prompt image data")
		}
		out = append(out, map[string]string{"type": "image", "mimeType": mime, "data": data})
	}
	return out, nil
}

func (h *Host) createSession(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Project string `json:"project"`
		Agent   string `json:"agent"`
	}
	if err := decode(w, r, &body); err != nil {
		problem(w, 400, err)
		return
	}
	if body.Agent != "" {
		problem(w, 501, errors.New("local sessions currently use pi"))
		return
	}
	cwd, err := h.project(body.Project)
	if err != nil {
		problem(w, 400, err)
		return
	}
	id := sessionID()
	s := newSession(id, filepath.Join(h.cfg.DataDir, "sessions", id+".jsonl"), h.cfg.Workspace)
	s.cwd = cwd
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		problem(w, 503, errors.New("runtime is stopping"))
		return
	}
	h.sessions[id] = s
	h.mu.Unlock()
	writeJSON(w, http.StatusCreated, map[string]string{"id": id, "title": s.title})
}

func (h *Host) transcript(w http.ResponseWriter, r *http.Request) {
	s, err := h.find(r.PathValue("id"))
	if err != nil {
		problem(w, 404, err)
		return
	}
	if err = s.refresh(); err != nil && !errors.Is(err, os.ErrNotExist) {
		problem(w, 500, err)
		return
	}
	before, err := strconv.Atoi(r.URL.Query().Get("before"))
	if err != nil && r.URL.Query().Has("before") {
		problem(w, 400, err)
		return
	}
	writeJSON(w, 200, s.transcript(before))
}

func (h *Host) options(w http.ResponseWriter, r *http.Request) {
	s, err := h.find(r.PathValue("id"))
	if err != nil {
		problem(w, 404, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	p, err := h.process(ctx, s)
	if err != nil {
		problem(w, 503, err)
		return
	}
	state, err := p.call(ctx, "get_state", nil)
	if err != nil {
		problem(w, 502, err)
		return
	}
	var current struct {
		Model    remotewire.Model `json:"model"`
		Thinking string           `json:"thinkingLevel"`
		Count    int              `json:"messageCount"`
	}
	if err = json.Unmarshal(state, &current); err != nil {
		problem(w, 502, err)
		return
	}
	raw, err := p.call(ctx, "get_available_models", nil)
	if err != nil {
		problem(w, 502, err)
		return
	}
	var models struct {
		Models []remotewire.Model `json:"models"`
	}
	if err = json.Unmarshal(raw, &models); err != nil {
		problem(w, 502, err)
		return
	}
	levelsRaw, err := p.call(ctx, "get_available_thinking_levels", nil)
	if err != nil {
		problem(w, 502, err)
		return
	}
	var thinking struct {
		Levels []string `json:"levels"`
	}
	if err = json.Unmarshal(levelsRaw, &thinking); err != nil {
		problem(w, 502, err)
		return
	}
	writeJSON(w, 200, remotewire.Options{Ready: true, Models: models.Models, Model: current.Model.ID, Provider: current.Model.Provider, Thinking: current.Thinking, Levels: thinking.Levels, Backend: "pi", BackendName: "pi", BackendLocked: current.Count > 0, Backends: []remotewire.Backend{{ID: "pi", Name: "pi"}}})
}

func (h *Host) commands(w http.ResponseWriter, r *http.Request) {
	s, err := h.find(r.PathValue("id"))
	if err != nil {
		problem(w, 404, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	p, err := h.process(ctx, s)
	if err != nil {
		problem(w, 503, err)
		return
	}
	raw, err := p.call(ctx, "get_commands", nil)
	if err != nil {
		problem(w, 502, err)
		return
	}
	var commands remotewire.Commands
	if err = json.Unmarshal(raw, &commands); err != nil {
		problem(w, 502, err)
		return
	}
	writeJSON(w, 200, commands)
}

func (h *Host) action(w http.ResponseWriter, r *http.Request) {
	s, err := h.find(r.PathValue("id"))
	if err != nil {
		problem(w, 404, err)
		return
	}
	var body map[string]any
	if err = decode(w, r, &body); err != nil {
		problem(w, 400, err)
		return
	}
	kind := r.PathValue("action")
	switch kind {
	case "prompt", "stop", "model", "thinking", "answer", "rename":
	case "backend":
		if body["backend"] != "pi" {
			problem(w, 501, errors.New("only the pi backend is installed"))
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
		return
	default:
		problem(w, 501, errors.New("this session action is not available in the local runtime"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	p, err := h.process(ctx, s)
	if err != nil {
		problem(w, 503, err)
		return
	}
	fields := map[string]any{}
	command := ""
	switch kind {
	case "prompt":
		message, _ := body["text"].(string)
		if strings.TrimSpace(message) == "" && body["images"] == nil {
			problem(w, 400, errors.New("prompt is empty"))
			return
		}
		fields["message"] = message
		if images, ok := body["images"]; ok {
			converted, imageErr := promptImages(images)
			if imageErr != nil {
				problem(w, 400, imageErr)
				return
			}
			fields["images"] = converted
		}
		s.mu.Lock()
		running := s.running
		s.mu.Unlock()
		if running {
			fields["streamingBehavior"] = "steer"
		}
		command = "prompt"
	case "stop":
		command = "abort"
	case "model":
		command = "set_model"
		fields["provider"] = body["provider"]
		fields["modelId"] = body["id"]
	case "thinking":
		command = "set_thinking_level"
		fields["level"] = body["level"]
	case "rename":
		title, _ := body["title"].(string)
		if strings.TrimSpace(title) == "" {
			problem(w, 400, errors.New("session name is empty"))
			return
		}
		command = "set_session_name"
		fields["name"] = title
	case "answer":
		s.mu.Lock()
		askID := s.askID
		s.mu.Unlock()
		if askID == "" {
			problem(w, 409, errors.New("there is no pending question"))
			return
		}
		if err = p.answer(askID, body); err != nil {
			problem(w, 502, err)
			return
		}
		s.mu.Lock()
		if s.askID == askID {
			s.ask = nil
			s.askID = ""
		}
		s.mu.Unlock()
		writeJSON(w, 200, map[string]bool{"ok": true})
		return
	}
	if _, err = p.call(ctx, command, fields); err != nil {
		problem(w, 502, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
