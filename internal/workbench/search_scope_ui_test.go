//go:build !js && !android && !ios

package workbench

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFileFilterCanLoadBeyondFirstWindow(t *testing.T) {
	a, screen, root, _ := startFileProjectApp(t)
	for i := 0; i < 65; i++ {
		if err := os.WriteFile(filepath.Join(root, fmt.Sprintf("needle-%02d.txt", i)), []byte("needle"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	a.scanWorkspaceFiles(root)
	screen.Type("id:files-search", "needle")
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:file-hit")) == 60 })
	input := screen.Find("id:files-search").ID
	if !screen.Exists("id:files-search-scope") || !screen.Exists("id:files-search-more") {
		t.Fatal("bounded file results have no scope or continuation")
	}
	screen.ScrollIntoView("id:files-search-more")
	screen.Press("id:files-search-more")
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:file-hit")) == 65 })
	if screen.Exists("id:files-search-more") || screen.Find("id:files-search").ID != input {
		t.Fatal("loading more did not finish or replaced the filter input")
	}
}

func TestContentSearchShowsItsBounds(t *testing.T) {
	root := t.TempDir()
	for i := 0; i < 45; i++ {
		if err := os.WriteFile(filepath.Join(root, fmt.Sprintf("file-%02d.txt", i)), []byte(strings.Repeat("needle\n", 8)), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	a, screen := startFileSearchFixture(t, root)
	screen.Type("id:file-search-input", "needle")
	screen.Press("id:file-search-go")
	screen.WaitUntil(5*time.Second, func() bool { return !a.fileSearchBusy.GetUntracked() })
	if len(a.fileSearchResults()) != fileSearchMaxHits {
		t.Fatal("fixture did not reach the overall match limit")
	}
	if !screen.Exists("id:file-search-scope") {
		t.Fatal("capped content search has no scope and narrowing guidance")
	}
	screen.Clear("id:file-search-input")
	screen.Type("id:file-search-input", "missing")
	screen.Press("id:file-search-go")
	screen.WaitUntil(5*time.Second, func() bool { return !a.fileSearchBusy.GetUntracked() })
	if len(a.fileSearchResults()) != 0 || !screen.Exists("id:file-search-scope") {
		t.Fatal("empty search hides its bounded coverage")
	}
}

func TestSessionSearchShowsIndexedTextBounds(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bounded.jsonl")
	if err := os.WriteFile(path, []byte(searchSession("bounded", "/workspace", "bounded", strings.Repeat("a", searchTextLimit)+"needle-outside")), 0o600); err != nil {
		t.Fatal(err)
	}
	doc, ok := readSearchDoc(path)
	if !ok || len(matchSearch(context.Background(), []searchDoc{doc}, "needle-outside", 0)) != 0 {
		t.Fatal("fixture did not exceed indexed text coverage")
	}
	a, screen := startSearchDialog(t)
	screen.Post(func() { a.searchDocs = []searchDoc{doc} })
	screen.Type("id:search-input", "needle-outside")
	screen.Post(a.runSearch)
	screen.WaitFor("text:没有匹配的会话", 5*time.Second)
	if !screen.Exists("id:search-index-scope") {
		t.Fatal("empty session search has no index coverage guidance")
	}
}
