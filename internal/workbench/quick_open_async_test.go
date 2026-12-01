//go:build !js && !android && !ios

package workbench

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func quickOpenReadFixture(t *testing.T, root string, recent []string) (*app, func() func()) {
	t.Helper()
	h, next := editorIOTestHost(t)
	cx := h.cx
	a := &app{cx: cx, cfg: config{RecentFiles: recent}, byID: map[string]*session{},
		activeID: core.NewSignal(cx, ""), quickOpen: core.NewSignal(cx, true),
		filesRev: core.NewSignal(cx, 0), files: newFileTree(cx)}
	a.files.root.Set(root)
	a.fileIdx.root, a.fileIdx.at = root, time.Now()
	a.fileIdx.files = []string{"indexed.txt"}
	return a, next
}

func writeQuickOpenFile(t *testing.T, root, rel string) string {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestQuickOpenRecentsPublishOnPost(t *testing.T) {
	root := t.TempDir()
	ignored := writeQuickOpenFile(t, root, "node_modules/recent.txt")
	indexed := writeQuickOpenFile(t, root, "indexed.txt")
	outside := writeQuickOpenFile(t, t.TempDir(), "outside.txt")
	a, next := quickOpenReadFixture(t, root, []string{ignored, indexed, ignored,
		filepath.Join(root, "missing.txt"), filepath.Dir(ignored), outside})
	recents := a.quickOpenRecents(a.cx)
	if !recents.Loading() {
		t.Fatal("recent-file validation did not start asynchronously")
	}
	if _, ok := recents.Get(); ok {
		t.Fatal("recent files published before the worker posted its result")
	}
	complete := next()
	// The pending read owns a copy; later config edits cannot mutate it.
	a.cfg.RecentFiles[0] = outside
	if err := os.Remove(ignored); err != nil {
		t.Fatal(err)
	}
	fileActionsUIBarrier(t, a, next)
	complete()
	items := a.quickOpenItems(recents)
	if len(items) != 2 || items[0].ID != "node_modules/recent.txt" || items[1].ID != "indexed.txt" || items[0].Group != items[1].Group {
		t.Fatalf("recent order, deduplication or skipped-folder support changed: %+v", items)
	}
	// Rebuilding candidates uses the published snapshot, without Stat on
	// the graph. A new background validation removes the now-missing file.
	a.filesRev.Update(func(n int) int { return n + 1 })
	if got := a.quickOpenItems(recents); len(got) != 1 || got[0].ID != "indexed.txt" {
		t.Fatalf("pending validation exposed old recents: %+v", got)
	}
	next()()
	if got := a.quickOpenItems(recents); len(got) != 1 || got[0].ID != "indexed.txt" {
		t.Fatalf("deleted recent file survived revalidation: %+v", got)
	}
}

func TestQuickOpenRecentsIgnorePreviousContext(t *testing.T) {
	for _, mode := range []string{"project", "close-reopen"} {
		t.Run(mode, func(t *testing.T) {
			first, second := t.TempDir(), t.TempDir()
			aPath := writeQuickOpenFile(t, first, "a.txt")
			bPath := writeQuickOpenFile(t, second, "b.txt")
			a, next := quickOpenReadFixture(t, first, []string{aPath})
			recents := a.quickOpenRecents(a.cx)
			old := next()
			if mode == "close-reopen" {
				a.quickOpen.Set(false)
			}
			a.cfg.RecentFiles = []string{bPath}
			a.files.root.Set(second)
			a.fileIdx.root, a.fileIdx.at = second, time.Now()
			a.fileIdx.files = nil
			a.quickOpen.Set(true)
			latest := next()
			latest()
			old()
			value, ok := recents.Get()
			if !ok || value.root != second || !slices.Equal(value.paths, []string{"b.txt"}) || recents.Loading() {
				t.Fatalf("previous context replaced current recents: value=%+v ok=%t loading=%t", value, ok, recents.Loading())
			}
			items := a.quickOpenItems(recents)
			if len(items) != 1 || items[0].ID != "b.txt" {
				t.Fatalf("current project candidates=%+v", items)
			}
		})
	}
}

func TestQuickOpenRecentReadCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := readQuickOpenRecents(ctx, quickOpenRecentSource{root: t.TempDir(), paths: []string{"unread.txt"}}, core.ResourceInfo{})
	if err != context.Canceled {
		t.Fatalf("cancelled recent read returned %v", err)
	}
}

func TestQuickOpenRefreshKeepsSearchInput(t *testing.T) {
	root := t.TempDir()
	recent := writeQuickOpenFile(t, root, "notes/recent.txt")
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, cfg: config{RecentFiles: []string{recent}}, byID: map[string]*session{},
			activeID: core.NewSignal(cx, ""), quickOpen: core.NewSignal(cx, true),
			filesRev: core.NewSignal(cx, 0), files: newFileTree(cx)}
		a.files.root.Set(root)
		a.fileIdx.root, a.fileIdx.at = root, time.Now()
		a.fileIdx.files = []string{"notes/recent.txt"}
		return core.View{Style: ui.FillRest, Children: []core.Node{a.quickOpenDialog()}}
	}, nsgotest.Size(960, 640), nsgotest.Idiom(core.IdiomDesktop))
	screen.WaitFor("role:option notes/recent.txt", 5*time.Second)
	screen.Type("label:文件名", "recent")
	before := screen.Find("label:文件名").ID
	screen.Post(func() { a.filesRev.Update(func(n int) int { return n + 1 }) })
	screen.WaitFor("role:option notes/recent.txt", 5*time.Second)
	screen.Type("label:文件名", ".txt")
	field := screen.Find("label:文件名")
	if field.ID != before || field.Text != "recent.txt" || !field.Focused {
		t.Fatalf("recent refresh replaced or interrupted the search: id=%v want=%v text=%q focused=%t", field.ID, before, field.Text, field.Focused)
	}
	screen.Screenshot("ui-audit/quick-open-refresh")
}
