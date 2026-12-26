package main

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestParallelIndexPreservesSequentialOffsets(t *testing.T) {
	var input strings.Builder
	var expected []displayEntry
	for i := 0; i < 390; i++ {
		// Alternate long and short jobs, broken rows and CRLF. End on a partial line.
		text := "plain"
		if i%3 == 0 {
			text = strings.Repeat("行\"", 24000)
		}
		line := fmt.Sprintf(`{"id":"m%d","parentId":"m%d","type":"message","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":%q}]}}`, i, i-1, text)
		if i%17 == 3 {
			line = "invalid"
		}
		if i%5 == 0 {
			line += "\r"
		}
		if e, ok := parseIndexEntry(line, int64(input.Len()), int64(len(line))); ok {
			expected = append(expected, e)
		}
		input.WriteString(line)
		if i < 389 {
			input.WriteByte('\n')
		}
	}
	path := filepath.Join(t.TempDir(), "mixed.jsonl")
	if err := os.WriteFile(path, []byte(input.String()), 0600); err != nil {
		t.Fatal(err)
	}
	snapshot, err := scanTable(path, int64(input.Len()), 1)
	if err != nil || snapshot.EndsWithNewline || snapshot.LastEntryID != "m389" || !reflect.DeepEqual(snapshot.Entries, expected) {
		t.Fatalf("scan lost order or identity: %v, %d entries, tail %s", err, len(snapshot.Entries), snapshot.LastEntryID)
	}
}

func BenchmarkLargeAssistantIndex(b *testing.B) {
	text := strings.Repeat("sample line ", 8500)
	line := fmt.Sprintf(`{"id":"assistant","type":"message","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":%q}]}}`, text)
	b.SetBytes(int64(len(line)))
	for b.Loop() {
		if entry, ok := parseIndexEntry(line, 0, int64(len(line))); !ok || entry.AssistantTopology == nil {
			b.Fatal("not indexed")
		}
	}
}
