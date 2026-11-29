//go:build !js && !android && !ios

package mobilehost

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalRuntimeInitialSessionFileKeepsPiIdentity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "session.jsonl")
	id, cwd := sessionID(), t.TempDir()
	if err := initSessionFile(path, id, cwd); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var header struct {
		Type    string `json:"type"`
		ID      string `json:"id"`
		Cwd     string `json:"cwd"`
		Version int    `json:"version"`
	}
	if err := json.Unmarshal(before, &header); err != nil {
		t.Fatal(err)
	}
	if header.Type != "session" || header.ID != id || header.Cwd != cwd || header.Version != 3 {
		t.Fatalf("header = %+v", header)
	}
	if err := initSessionFile(path, sessionID(), t.TempDir()); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(path)
	if err != nil || string(after) != string(before) {
		t.Fatalf("existing session changed: %v", err)
	}
}

func TestLocalRuntimeSessionFollowsBranchAndRestoresProject(t *testing.T) {
	h, _ := newTestHost(t)
	cwd := filepath.Join(h.cfg.Workspace, "project")
	if err := os.Mkdir(cwd, 0700); err != nil {
		t.Fatal(err)
	}
	id := sessionID()
	path := filepath.Join(h.cfg.DataDir, "sessions", id+".jsonl")
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	encoder := json.NewEncoder(file)
	if err = encoder.Encode(map[string]any{"type": "session", "id": id, "cwd": cwd}); err != nil {
		t.Fatal(err)
	}
	for _, entry := range []struct{ id, parent, role, text string }{{"u1", "", "user", "first"}, {"a1", "u1", "assistant", "first result"}, {"u2", "a1", "user", "abandoned"}, {"a2", "u2", "assistant", "old branch"}, {"u3", "a1", "user", "new branch"}, {"a3", "u3", "assistant", "current result"}} {
		if err = encoder.Encode(map[string]any{"type": "message", "id": entry.id, "parentId": entry.parent, "message": map[string]string{"role": entry.role, "content": entry.text}}); err != nil {
			t.Fatal(err)
		}
	}
	if err = file.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := h.find(id)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.refresh(); err != nil {
		t.Fatal(err)
	}
	got := s.transcript(0)
	if s.cwd != cwd || len(got.Messages) != 4 || got.Messages[2].Text != "new branch" {
		t.Fatalf("cwd=%q transcript=%+v", s.cwd, got)
	}
}

func TestLocalRuntimeSessionDefersIncompleteRecord(t *testing.T) {
	h, _ := newTestHost(t)
	id := sessionID()
	path := filepath.Join(h.cfg.DataDir, "sessions", id+".jsonl")
	header, _ := json.Marshal(map[string]string{"type": "session", "cwd": h.cfg.Workspace})
	line := []byte(`{"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":"kept"}}`)
	data := append(append(header, '\n'), line[:len(line)-4]...)
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	s, err := h.find(id)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.refresh(); err != nil {
		t.Fatal(err)
	}
	if s.offset != int64(len(header)+1) {
		t.Fatalf("partial offset = %d", s.offset)
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = file.Write(append(line[len(line)-4:], '\n')); err != nil {
		t.Fatal(err)
	}
	if err = file.Close(); err != nil {
		t.Fatal(err)
	}
	if err = s.refresh(); err != nil {
		t.Fatal(err)
	}
	if got := s.transcript(0); len(got.Messages) != 1 || got.Messages[0].Text != "kept" {
		t.Fatalf("append transcript=%+v", got)
	}
}

func TestLocalRuntimeTranscriptBoundsEncodedPayload(t *testing.T) {
	s := newSession(sessionID(), "unused", "unused")
	parent := ""
	for i := 0; i < 200; i++ {
		id := sessionID()
		raw, _ := json.Marshal(map[string]string{"role": "assistant", "content": strings.Repeat("<", 40000)})
		s.entries[id] = diskEntry{Type: "message", ID: id, ParentID: parent, Message: raw}
		s.order = append(s.order, id)
		parent = id
	}
	s.leaf = parent
	got := s.transcript(0)
	encoded, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	if len(encoded) > 3<<20 || !got.Truncated || len(got.Messages) > 120 {
		t.Fatalf("bounded transcript: bytes=%d rows=%d truncated=%v", len(encoded), len(got.Messages), got.Truncated)
	}
}

func TestLocalRuntimeImagesTranslateClientWireFormat(t *testing.T) {
	images, err := promptImages([]any{map[string]any{"mime": "image/png", "data": "aGVsbG8="}})
	if err != nil || len(images) != 1 || images[0]["mimeType"] != "image/png" || images[0]["type"] != "image" {
		t.Fatalf("images=%+v error=%v", images, err)
	}
	for _, value := range []any{"not an array", []any{map[string]any{"mime": "text/html", "data": "aGVsbG8="}}, []any{map[string]any{"mime": "image/png", "data": "bad base64"}}} {
		if _, err := promptImages(value); err == nil {
			t.Fatalf("accepted image input %+v", value)
		}
	}
}
