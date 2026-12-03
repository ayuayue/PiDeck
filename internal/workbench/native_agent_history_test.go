//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/sessionimport"
)

func TestScanNativeFilesPrefersTranscriptTimeToFileModification(t *testing.T) {
	root, project := t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_IMPORT_CLAUDE_DIR", root)
	transcriptTime := time.Date(2022, 4, 5, 6, 7, 8, 0, time.UTC)
	path := filepath.Join(root, "session.jsonl")
	body := `{"type":"user","sessionId":"session","cwd":` + `"` + filepath.ToSlash(project) + `"` +
		`,"timestamp":"2022-04-05T06:07:08Z","message":{"role":"user","content":"old session"}}` + "\n"
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	mtime := time.Now().Add(24 * time.Hour)
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatal(err)
	}

	rows, err := scanNativeFiles(*sessionimport.Claude, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("rows = %+v, want one session", rows)
	}
	if !rows[0].Updated.Equal(transcriptTime) {
		t.Fatalf("updated = %v, want transcript timestamp %v", rows[0].Updated, transcriptTime)
	}
}

