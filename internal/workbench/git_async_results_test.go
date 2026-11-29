//go:build !js && !android && !ios

package workbench

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

func newGitPatchTestApp(t *testing.T, dir string) (*app, <-chan func()) {
	t.Helper()
	a, posts := newGitBlameTestApp(t, dir)
	a.gitDiffOpen = core.NewSignal(a.cx, false)
	a.gitDiffTitle = core.NewSignal(a.cx, "")
	a.gitDiffSub = core.NewSignal(a.cx, "")
	a.gitDiffPatch = core.NewSignal(a.cx, "")
	a.gitDiffLoading = core.NewSignal(a.cx, false)
	return a, posts
}

func TestGitPatchIgnoresPreviousContext(t *testing.T) {
	dir, _ := gitFixture(t)
	for _, failed := range []bool{false, true} {
		for _, mode := range []string{"file", "reopen", "project", "close"} {
			name := mode + "/success"
			if failed {
				name = mode + "/error"
			}
			t.Run(name, func(t *testing.T) {
				a, posts := newGitPatchTestApp(t, dir)
				args := []string{"show", "HEAD:note.txt"}
				if failed {
					args = []string{"show", "HEAD:missing.txt"}
				}
				a.showPatch(patchRequest{runner: a.git.runner(), args: args, title: "old", failure: "failed: "})
				nextGitBlamePost(t, posts)() // reveal the pane tab
				old := nextGitBlamePost(t, posts)
				var current func()
				switch mode {
				case "file", "reopen":
					if mode == "reopen" {
						a.gitDiffOpen.Set(false)
					}
					a.showPatch(patchRequest{runner: a.git.runner(), args: []string{"show", "HEAD:note.txt"}, title: "current"})
					nextGitBlamePost(t, posts)()
					current = nextGitBlamePost(t, posts)
				case "project":
					a.git.attach(&workspace{Path: t.TempDir(), Target: localTarget})
					nextGitBlamePost(t, posts)()
				case "close":
					a.gitDiffOpen.Set(false)
				}
				a.gitDiffPatch.Set("current patch")
				a.gitDiffLoading.Set(true)
				old()
				if a.gitDiffPatch.GetUntracked() != "current patch" || !a.gitDiffLoading.GetUntracked() {
					t.Fatal("old patch completion replaced the current patch or its loading state")
				}
				if current != nil {
					current()
					if a.gitDiffLoading.GetUntracked() || a.gitDiffPatch.GetUntracked() == "current patch" {
						t.Fatal("current patch completion was not published")
					}
					patch := a.gitDiffPatch.GetUntracked()
					old()
					if a.gitDiffPatch.GetUntracked() != patch {
						t.Fatal("old patch overwrote an already completed newer patch")
					}
				}
			})
		}
	}
}

func TestGitStashIgnoresPreviousContext(t *testing.T) {
	dir, run := gitFixture(t)
	if err := os.WriteFile(filepath.Join(dir, "note.txt"), []byte("stashed change\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	run("stash", "push", "-m", "fixture stash")
	for _, failed := range []bool{false, true} {
		for _, mode := range []string{"project", "reopen", "close"} {
			name := mode + "/success"
			if failed {
				name = mode + "/error"
			}
			t.Run(name, func(t *testing.T) {
				root := dir
				if failed {
					root = t.TempDir()
				}
				a, posts := newGitBlameTestApp(t, root)
				a.gitStashOpen = core.NewSignal(a.cx, false)
				a.gitStashList = core.NewSignalFunc(a.cx, []gitStashEntry(nil), nil)
				a.gitStashBusy = core.NewSignal(a.cx, false)
				a.gitStashErr = core.NewSignal(a.cx, "")
				a.openGitStashList()
				old := nextGitBlamePost(t, posts)
				switch mode {
				case "project":
					a.git.attach(&workspace{Path: t.TempDir(), Target: localTarget})
					nextGitBlamePost(t, posts)()
				case "reopen":
					a.gitStashOpen.Set(false)
					a.openGitStashList()
				case "close":
					a.gitStashOpen.Set(false)
				}
				want := []gitStashEntry{{Ref: "current", Subject: "current context"}}
				a.gitStashList.Set(want)
				a.gitStashErr.Set("current notice")
				old()
				if !reflect.DeepEqual(a.gitStashList.GetUntracked(), want) || a.gitStashErr.GetUntracked() != "current notice" || !a.gitStashBusy.GetUntracked() {
					t.Fatal("old stash completion changed the current list, error, or loading state")
				}
				if mode == "reopen" {
					nextGitBlamePost(t, posts)()
					if a.gitStashBusy.GetUntracked() {
						t.Fatal("current stash completion did not end loading")
					}
					if failed {
						if a.gitStashErr.GetUntracked() == "current notice" {
							t.Fatal("current stash failure was not published")
						}
					} else if got := a.gitStashList.GetUntracked(); len(got) != 1 || got[0].Ref != "stash@{0}" {
						t.Fatalf("current stash list = %+v", got)
					}
				}
			})
		}
	}
}

func TestCommitSummaryPreservesNewerDraftAndProject(t *testing.T) {
	fakeProviders(t)
	dir, _ := gitFixture(t)
	if err := os.WriteFile(filepath.Join(dir, "note.txt"), []byte("summary change\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"unchanged", "draft", "project", "failure"} {
		t.Run(mode, func(t *testing.T) {
			a, posts := newGitBlameTestApp(t, dir)
			a.toaster = ui.NewToaster(a.cx)
			a.aiBusy = core.NewSignal(a.cx, "")
			a.cfg.ToolModels = map[string]toolModelCfg{"commit": {Provider: "fake", Model: "fast"}}
			a.git.msg.Set("original draft")
			called := make(chan struct{}, 1)
			a.llmFn = func(tool, system, prompt string, max int) (string, error) {
				called <- struct{}{}
				if mode == "failure" {
					return "", errors.New("fixture failure")
				}
				return "generated summary", nil
			}
			a.generateCommitMessage()
			select {
			case <-called:
			case <-time.After(5 * time.Second):
				t.Fatal("summary fixture was not called")
			}
			result := nextGitBlamePost(t, posts)
			want := "generated summary"
			switch mode {
			case "draft":
				want = "newer user draft"
				a.git.msg.Set(want)
			case "project":
				a.git.attach(&workspace{Path: t.TempDir(), Target: localTarget})
				nextGitBlamePost(t, posts)()
				want = "another project draft"
				a.git.msg.Set(want)
			case "failure":
				want = "original draft"
			}
			result()
			if got := a.git.msg.GetUntracked(); got != want {
				t.Fatalf("summary replaced current draft: got=%q want=%q", got, want)
			}
			if a.aiBusy.GetUntracked() != "" {
				t.Fatal("summary request did not clear its busy state")
			}
		})
	}
}
