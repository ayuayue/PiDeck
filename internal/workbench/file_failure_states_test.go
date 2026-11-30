//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestFileTreeReadFailureAndRetry(t *testing.T) {
	for _, nested := range []bool{false, true} {
		name := "root"
		if nested {
			name = "nested"
		}
		t.Run(name, func(t *testing.T) {
			a, screen, first, _ := startFileProjectApp(t)
			path := filepath.Join(first, "unavailable")
			if nested {
				if err := os.Mkdir(path, 0o755); err != nil {
					t.Fatal(err)
				}
				screen.Post(a.files.reload)
				screen.WaitFor("role:button unavailable", 5*time.Second)
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
				screen.Press("role:button unavailable")
			} else {
				screen.Post(func() { a.files.watch(path) })
			}
			screen.WaitFor("id:files-read-error", 5*time.Second)
			if screen.Exists("text:目录为空") {
				t.Fatal("directory read failure shown as empty")
			}
			if err := os.Mkdir(path, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(path, "recovered.txt"), []byte("ok"), 0o600); err != nil {
				t.Fatal(err)
			}
			screen.Press("id:files-read-retry")
			screen.WaitFor("role:button recovered.txt", 5*time.Second)
			if screen.Exists("id:files-read-error") {
				t.Fatal("successful retry kept the old error")
			}
		})
	}
}

func TestFileTreeIgnoresPreviousRootFailure(t *testing.T) {
	posts := make(chan func(), 4)
	cx := core.NewRoot(core.RootOptions{Post: func(fn func()) { posts <- fn }})
	defer cx.Dispose()
	tree := newFileTree(cx)
	first := filepath.Join(t.TempDir(), "not-a-directory")
	if err := os.WriteFile(first, []byte("file"), 0o600); err != nil {
		t.Fatal(err)
	}
	readPost := func() func() {
		select {
		case fn := <-posts:
			return fn
		case <-time.After(5 * time.Second):
			t.Fatal("directory completion was not posted")
			return nil
		}
	}
	tree.watch(first)
	if !tree.busy.GetUntracked() {
		t.Fatal("initial read has no loading state")
	}
	old := readPost()
	second := t.TempDir()
	tree.watch(second)
	current := readPost()
	old()
	if !tree.busy.GetUntracked() || tree.err.GetUntracked() != "" {
		t.Fatal("old read changed current loading/error state")
	}
	current()
	if tree.busy.GetUntracked() || tree.err.GetUntracked() != "" {
		t.Fatal("successful empty directory did not settle cleanly")
	}
	tree.watch(first)
	readPost()()
	if tree.err.GetUntracked() == "" {
		t.Fatal("non-directory was treated as empty")
	}
}

func TestPreviewFailureKeepsAlternativeActions(t *testing.T) {
	for _, tc := range []struct {
		name, kind string
		editable   bool
	}{
		{"large.md", previewMarkdown, true}, {"broken.docx", previewDocx, false}, {"missing.md", previewMarkdown, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			path := filepath.Join(t.TempDir(), tc.name)
			if tc.name != "missing.md" {
				data := "broken"
				if tc.name == "large.md" {
					data = strings.Repeat("a", textPreviewBytes+1)
				}
				if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			p, err := readFilePreview(path, tc.kind)
			if err == nil {
				t.Fatal("fixture must fail preview")
			}
			p.err = err.Error()
			var a *app
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newApp(cx)
				a.preview.Set(&p)
				return a.previewPane()
			}, nsgotest.Size(1000, 750))
			t.Cleanup(a.closeDiag)
			if !screen.Exists("id:preview-open-native") {
				t.Fatal("preview failure removed system-open action")
			}
			if screen.Exists("id:preview-edit-text") != tc.editable {
				t.Fatal("text alternative does not match the file kind")
			}
			if !screen.Exists("id:preview-retry") {
				t.Fatal("preview failure has no retry")
			}
			if tc.name == "large.md" {
				screen.Press("id:preview-edit-text")
				screen.WaitUntil(5*time.Second, func() bool {
					file := a.editor.activeFile()
					return file != nil && !file.Loading.GetUntracked()
				})
				if file := a.editor.activeFile(); file.Err.GetUntracked() != "" || file.Text.GetUntracked() != strings.Repeat("a", textPreviewBytes+1) {
					t.Fatal("large preview could not be edited")
				}
			} else if tc.name == "missing.md" {
				if err := os.WriteFile(path, []byte("# Recovered"), 0o600); err != nil {
					t.Fatal(err)
				}
				screen.Press("id:preview-retry")
				screen.WaitFor("text:Recovered", 5*time.Second)
			}
		})
	}
}
