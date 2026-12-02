//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"

	"example.com/pideck/internal/viewkit"
)

func waitAnnouncementWrite(t *testing.T, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("announcement cache write did not finish")
	}
}

func TestAnnouncementWritesWaitAndKeepSnapshot(t *testing.T) {
	dir := t.TempDir()
	gate := make(chan struct{})
	var release sync.Once
	var pending <-chan struct{}
	t.Cleanup(func() {
		release.Do(func() { close(gate) })
		if pending != nil {
			waitAnnouncementWrite(t, pending)
		}
	})
	a := &app{st: &store{dir: dir}, announceWriteTail: gate,
		announceItems: []announceItem{{ID: "news", Title: "Original title"}},
		announceRead:  map[string]bool{"read-first": true},
	}
	a.announceMu.Lock()
	done := a.saveAnnouncementsLocked()
	pending = done
	a.announceMu.Unlock()
	select {
	case <-done:
		t.Fatal("announcement save ignored the preceding write and performed disk I/O inline")
	default:
	}
	if _, err := os.Stat(a.announceCachePath()); !os.IsNotExist(err) {
		t.Fatalf("announcement cache was written before its predecessor: %v", err)
	}
	a.announceMu.Lock()
	a.announceItems[0].Title = "Changed after queueing"
	a.announceRead["read-later"] = true
	a.announceMu.Unlock()
	release.Do(func() { close(gate) })
	waitAnnouncementWrite(t, done)
	cache := readAnnouncementCache(a.announceCachePath())
	if cache == nil || len(cache.Items) != 1 || cache.Items[0].Title != "Original title" || !slices.Equal(cache.Read, []string{"read-first"}) {
		t.Fatalf("queued announcement snapshot changed with the live graph: %+v", cache)
	}
}

func TestAnnouncementWritesPreserveOrder(t *testing.T) {
	dir := t.TempDir()
	gate := make(chan struct{})
	var release sync.Once
	var pending <-chan struct{}
	t.Cleanup(func() {
		release.Do(func() { close(gate) })
		if pending != nil {
			waitAnnouncementWrite(t, pending)
		}
	})
	a := &app{st: &store{dir: dir}, announceWriteTail: gate,
		announceItems: []announceItem{{ID: "news", Title: "First"}},
		announceRead:  map[string]bool{},
	}
	a.announceMu.Lock()
	first := a.saveAnnouncementsLocked()
	a.announceItems[0].Title = "Latest"
	a.announceRead["news"] = true
	last := a.saveAnnouncementsLocked()
	pending = last
	a.announceMu.Unlock()
	release.Do(func() { close(gate) })
	waitAnnouncementWrite(t, last)
	waitAnnouncementWrite(t, first)
	cache := readAnnouncementCache(a.announceCachePath())
	if cache == nil || len(cache.Items) != 1 || cache.Items[0].Title != "Latest" || !slices.Equal(cache.Read, []string{"news"}) {
		t.Fatalf("an older announcement write replaced the latest snapshot: %+v", cache)
	}
}

func TestAnnouncementWriteFailureDoesNotBlockNext(t *testing.T) {
	a := &app{st: &store{dir: t.TempDir()}, announceItems: []announceItem{{ID: "news", Title: "First"}}}
	path := a.announceCachePath()
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	a.announceMu.Lock()
	failed := a.saveAnnouncementsLocked()
	a.announceMu.Unlock()
	waitAnnouncementWrite(t, failed)
	if len(a.diagSnapshot()) == 0 {
		t.Fatal("failed announcement write was not recorded in diagnostics")
	}
	if info, err := os.Stat(path); err != nil || !info.IsDir() {
		t.Fatalf("failed cache write changed its existing destination: info=%v err=%v", info, err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	a.announceMu.Lock()
	a.announceItems[0].Title = "Recovered"
	done := a.saveAnnouncementsLocked()
	a.announceMu.Unlock()
	waitAnnouncementWrite(t, done)
	cache := readAnnouncementCache(path)
	if cache == nil || len(cache.Items) != 1 || cache.Items[0].Title != "Recovered" {
		t.Fatalf("failed predecessor blocked a later announcement save: %+v", cache)
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil || len(entries) != 1 {
		t.Fatalf("announcement writes left temporary files: entries=%v err=%v", entries, err)
	}
}

func TestAnnouncementReadMarksDoNotBlockGraph(t *testing.T) {
	dir := t.TempDir()
	gate := make(chan struct{})
	var release sync.Once
	var pending <-chan struct{}
	t.Cleanup(func() {
		release.Do(func() { close(gate) })
		if pending != nil {
			waitAnnouncementWrite(t, pending)
		}
	})
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, st: &store{dir: dir}, announceWriteTail: gate,
			announceItems: []announceItem{{ID: "news", Title: "Unread news", Level: announceInfo, Category: announceNotice}},
			announceRead:  map[string]bool{}, announceRev: core.NewSignal(cx, 0),
		}
		return core.View{Style: ui.FillRest, Children: []core.Node{
			ui.Button{TestID: "mark-announcements-read", Text: "Mark read", OnPress: a.markAnnouncementsRead},
			core.Text{TestID: "announcement-read-status", ContentFunc: func() string {
				a.announceRev.Get()
				if a.announceUnread() == 0 {
					return "read"
				}
				return "unread"
			}},
		}}
	}, nsgotest.Size(360, 220))
	screen.Press("id:mark-announcements-read")
	screen.WaitUntil(5*time.Second, func() bool { return screen.Find("id:announcement-read-status").Text == "read" })
	onNativeUI(t, screen, a, func() { pending = a.announceWriteTail })
	if pending == nil {
		t.Fatal("read marks were not queued behind the pending cache write")
	}
	if _, err := os.Stat(a.announceCachePath()); !os.IsNotExist(err) {
		t.Fatalf("marking news read performed disk I/O before the predecessor finished: %v", err)
	}
	release.Do(func() { close(gate) })
	waitAnnouncementWrite(t, pending)
	announcementWrites.Wait()
	cache := readAnnouncementCache(a.announceCachePath())
	if cache == nil || !slices.Equal(cache.Read, []string{"news"}) {
		t.Fatalf("accepted read marks were not flushed: %+v", cache)
	}
}
