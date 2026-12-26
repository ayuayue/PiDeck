package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestScanTableNeverReadsPastObservedSnapshot(t *testing.T) {
	path := filepath.Join(t.TempDir(), "active.jsonl")
	head := "{\"id\":\"s1\",\"type\":\"session\"}\n"
	first := "{\"id\":\"u1\",\"parentId\":\"s1\",\"type\":\"message\",\"message\":{\"role\":\"user\"}}\n"
	second := "{\"id\":\"u2\",\"parentId\":\"u1\",\"type\":\"message\",\"message\":{\"role\":\"user\"}}\n"
	if err := os.WriteFile(path, []byte(head+first+second), 0o600); err != nil {
		t.Fatal(err)
	}
	// The writer has appended past the size observed by a cold or incremental scan.
	observed := int64(len(head + first))
	cold, err := scanTable(path, observed, 0)
	if err != nil {
		t.Fatal(err)
	}
	if cold.LastEntryID != "u1" || len(cold.Entries) != 2 || !cold.EndsWithNewline {
		t.Fatalf("cold scan escaped snapshot: ids=%d last=%q endsWithNewline=%v", len(cold.Entries), cold.LastEntryID, cold.EndsWithNewline)
	}
	warm, err := scanTableFrom(path, observed, 0, int64(len(head)), cold.Entries[:1], "s1", 0)
	if err != nil {
		t.Fatal(err)
	}
	if warm.LastEntryID != "u1" || len(warm.Entries) != 2 || !warm.EndsWithNewline {
		t.Fatalf("incremental scan escaped snapshot: ids=%d last=%q endsWithNewline=%v", len(warm.Entries), warm.LastEntryID, warm.EndsWithNewline)
	}
	complete, err := scanTableFrom(path, int64(len(head+first+second)), 0, observed, warm.Entries, warm.LastEntryID, 0)
	if err != nil || len(complete.Entries) != 3 || complete.LastEntryID != "u2" {
		t.Fatalf("next generation did not discover the append: ids=%d last=%q err=%v", len(complete.Entries), complete.LastEntryID, err)
	}
	if _, err := scanTable(path, int64(len(head+first+second)+1), 0); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("truncated snapshot must not be published: %v", err)
	}
}
