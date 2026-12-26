package main

import (
	"encoding/json"
	"strings"
)

type assistantCallHead struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type assistantTopology struct {
	Text       bool                `json:"text"`
	Thinking   bool                `json:"thinking"`
	StopReason string              `json:"stopReason"`
	Calls      []assistantCallHead `json:"calls"`
}

// Match JavaScript String.prototype.trim instead of the broader Unicode Space property.
func hasAssistantText(value string) bool {
	return strings.TrimFunc(value, func(r rune) bool {
		if (r >= 9 && r <= 13) || (r >= 0x2000 && r <= 0x200A) {
			return true
		}
		switch r {
		case 0x20, 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
			return true
		}
		return false
	}) != ""
}

// Keep parity with sessionAssistantTopology.indexAssistantTopology. Never
// persist body text or tool arguments in this routing descriptor.
func indexAssistantTopology(message jsonObject) *assistantTopology {
	role, _ := rawString(message, "role")
	api, _ := rawString(message, "api")
	stop, _ := rawString(message, "stopReason")
	if role != "assistant" || api == "openai-images" || (stop != "stop" && stop != "toolUse") {
		return nil
	}
	for _, key := range []string{"imageGen", "videoGen"} {
		if value, ok := message[key]; ok && !isNullRaw(value) {
			return nil
		}
	}
	state := assistantTopology{StopReason: stop, Calls: make([]assistantCallHead, 0)}
	if value, ok := rawString(message, "content"); ok {
		if !hasAssistantText(value) {
			return nil
		}
		state.Text = true
		return &state
	}
	var blocks []json.RawMessage
	if json.Unmarshal(message["content"], &blocks) != nil {
		return nil
	}
	for _, raw := range blocks {
		block, ok := decodeObject(raw)
		kind, _ := rawString(block, "type")
		if !ok {
			return nil
		}
		switch kind {
		case "text":
			value, ok := rawString(block, "text")
			if !ok {
				return nil
			}
			state.Text = state.Text || hasAssistantText(value)
		case "thinking":
			value, ok := rawString(block, "thinking")
			if raw, exists := block["thinking"]; !exists || isNullRaw(raw) {
				value, ok = rawString(block, "text")
			}
			if !ok {
				return nil
			}
			state.Thinking = state.Thinking || hasAssistantText(value)
		case "toolCall":
			id, _ := rawString(block, "id")
			name, _ := rawString(block, "name")
			if len(state.Calls) >= 128 || !hasAssistantText(id) || !hasAssistantText(name) {
				return nil
			}
			state.Calls = append(state.Calls, assistantCallHead{ID: id, Name: name})
		default:
			return nil
		}
	}
	if !state.Text && !state.Thinking {
		return nil
	}
	return &state
}
