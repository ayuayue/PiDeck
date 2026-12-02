//go:build !js && !android && !ios

package workbench

import (
	"slices"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
)

func TestQuickOpenMergesRecentsWithWorkspaceIndex(t *testing.T) {
	root := t.TempDir()
	recent := writeQuickOpenFile(t, root, "nested/recent.txt")
	indexed := writeQuickOpenFile(t, root, "first.txt")
	a, next := quickOpenReadFixture(t, root, []string{recent, indexed, recent})
	a.fileIdx.files = nil
	a.fileIdx.loading = true
	recents := a.quickOpenRecents(a.cx)
	if items := a.quickOpenItems(recents); len(items) != 0 || !a.fileIndexBusy(root) {
		t.Fatalf("pending index and recents = %+v, index busy=%v", items, a.fileIndexBusy(root))
	}
	next()()
	if items := a.quickOpenItems(recents); len(items) != 2 || items[0].ID != "nested/recent.txt" || items[1].ID != "first.txt" {
		t.Fatalf("ready recents were lost while the index was pending: %+v", items)
	}

	a.fileIdx.files = []string{"first.txt", "nested/recent.txt", "other.txt"}
	a.fileIdx.at = time.Now()
	a.fileIdx.loading = false
	var ids, groups []string
	for _, item := range a.quickOpenItems(recents) {
		ids = append(ids, item.ID)
		groups = append(groups, item.Group)
	}
	if want := []string{"nested/recent.txt", "first.txt", "other.txt"}; !slices.Equal(ids, want) {
		t.Fatalf("quick-open IDs = %v, want %v", ids, want)
	}
	if want := []string{apptext.T("最近"), apptext.T("最近"), apptext.T("文件")}; !slices.Equal(groups, want) {
		t.Fatalf("quick-open groups = %v, want %v", groups, want)
	}
	if a.fileIndexBusy(root) {
		t.Fatal("fresh workspace index triggered an extra scan")
	}
}
