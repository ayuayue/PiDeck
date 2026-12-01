//go:build !js && !android && !ios

package workbench

import (
	"path/filepath"
	"slices"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
)

func TestQuickOpenRecentsUseWorkspaceIndex(t *testing.T) {
	// The snapshot is the only existence source: none of these paths is on disk.
	root := filepath.Join(t.TempDir(), "indexed-only")
	cx := core.NewRoot(core.RootOptions{CheckCommits: true})
	defer cx.Dispose()
	a := &app{
		cx: cx, activeID: core.NewSignal(cx, ""), filesRev: core.NewSignal(cx, 0),
		files: newFileTree(cx),
		cfg: config{RecentFiles: []string{
			filepath.Join(root, "nested", "recent.txt"),
			filepath.Join(root, "removed.txt"),
			filepath.Join(root, "first.txt"),
			filepath.Join(root, "nested", "recent.txt"),
			root,
			filepath.Join(root, "nested"),
			filepath.Join(root, "..", "outside.txt"),
		}},
		fileIdx: fileIndexCache{root: root, at: time.Now(), files: []string{"first.txt", "nested/recent.txt", "other.txt"}},
	}
	a.files.root.Set(root)
	items := a.quickOpenItems()
	var ids, groups []string
	for _, item := range items {
		ids = append(ids, item.ID)
		groups = append(groups, item.Group)
	}
	if want := []string{"nested/recent.txt", "first.txt", "other.txt"}; !slices.Equal(ids, want) {
		t.Fatalf("quick-open IDs = %v, want %v", ids, want)
	}
	if want := []string{apptext.T("最近"), apptext.T("最近"), apptext.T("文件")}; !slices.Equal(groups, want) {
		t.Fatalf("quick-open groups = %v, want %v", groups, want)
	}
	if a.fileIdx.loading {
		t.Fatal("fresh workspace snapshot triggered an extra scan")
	}

	// Replacing the existing index removes stale recents and adds newly indexed
	// recents immediately; neither filtering nor rendering owns another cache.
	a.fileIdx.files = []string{"other.txt", "removed.txt"}
	items = a.quickOpenItems()
	if len(items) != 2 || items[0].ID != "removed.txt" || items[0].Group != apptext.T("最近") || items[1].ID != "other.txt" || items[1].Group != apptext.T("文件") {
		t.Fatalf("quick-open after index replacement = %+v", items)
	}
	if got := a.recentFilesFor("", a.fileIdx.files); len(got) != 0 {
		t.Fatalf("recents without a workspace = %v", got)
	}
}

func TestQuickOpenRecentsWaitForCurrentIndex(t *testing.T) {
	root := filepath.Join(t.TempDir(), "loading")
	cx := core.NewRoot(core.RootOptions{CheckCommits: true})
	defer cx.Dispose()
	a := &app{
		cx: cx, activeID: core.NewSignal(cx, ""), filesRev: core.NewSignal(cx, 0),
		files:   newFileTree(cx),
		cfg:     config{RecentFiles: []string{filepath.Join(root, "recent.txt")}},
		fileIdx: fileIndexCache{root: root, loading: true},
	}
	a.files.root.Set(root)
	if items := a.quickOpenItems(); len(items) != 0 || !a.fileIndexBusy(root) {
		t.Fatalf("pending index = %+v, busy=%v", items, a.fileIndexBusy(root))
	}
	a.fileIdx.files, a.fileIdx.at, a.fileIdx.loading = []string{"recent.txt"}, time.Now(), false
	a.filesRev.Update(func(n int) int { return n + 1 })
	if items := a.quickOpenItems(); len(items) != 1 || items[0].ID != "recent.txt" || items[0].Group != apptext.T("最近") || a.fileIndexBusy(root) {
		t.Fatalf("completed index = %+v, busy=%v", items, a.fileIndexBusy(root))
	}
}
