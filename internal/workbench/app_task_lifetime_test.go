//go:build !js && !android && !ios

package workbench

import (
	"testing"
	"time"
)

func TestArchiveOpenOutlivesResultView(t *testing.T) {
	a, screen, hit := searchArchiveFixture(t)
	onNativeUI(t, screen, a, func() {
		view := a.cx.Child()
		view.Post(func() {
			result := &searchResult{query: "archive", hits: []searchHit{hit}}
			a.searchText.Set(result.query)
			a.searchResults.Set(result)
			a.searchOpen.Set(true)
			a.chooseSearchHit(result, hit)
			view.Dispose()
		})
	})
	screen.WaitUntil(5*time.Second, func() bool { return a.activeID.GetUntracked() == hit.ID })
	onNativeUI(t, screen, a, func() {
		if s := a.byID[hit.ID]; s == nil || s.backend != "acp" || a.searchCancel != nil {
			t.Error("disposing the selected result view discarded its archive open")
		}
	})
}

func TestQueuedDropOutlivesComposerView(t *testing.T) {
	a, s, posts := newFileDropFixture(t)
	a.lifetime = a.cx.Context()
	gate := make(chan struct{})
	defer func() {
		if !channelClosed(gate) {
			close(gate)
		}
	}()
	s.dropTail = gate
	path := writeDropFixture(t, s.WS, "queued.txt", []byte("reference"))
	view := a.cx.Child()
	view.Post(func() { a.dropFiles(s, []string{path}) })
	applyFileDrop(t, posts)
	done := s.dropTail
	view.Dispose()
	a.activeID.Set("another-session")
	close(gate)
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("queued drop did not finish after its predecessor")
	}
	select {
	case publish := <-posts:
		publish()
	default:
		t.Fatal("disposing the composer left its accepted drop pending without publication")
	}
	if s.dropPending.GetUntracked() != 0 || s.draft.GetUntracked() != "@queued.txt " || a.activeID.GetUntracked() != "another-session" {
		t.Fatalf("accepted drop lost its owner or left sending blocked: pending=%d draft=%q active=%q", s.dropPending.GetUntracked(), s.draft.GetUntracked(), a.activeID.GetUntracked())
	}
}

func TestPiSettingsReloadOutlivesSettingsView(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"persisted-after-save"}`)
	a, posts := piSettingsLoadTestApp(t)
	a.lifetime = a.cx.Context()
	gate := make(chan struct{})
	defer func() {
		if !channelClosed(gate) {
			close(gate)
		}
	}()
	a.piSet.saveDone = gate
	view := a.cx.Child()
	view.Post(a.loadPiSettings)
	nextPiSettingsLoadPost(t, posts)()
	view.Dispose()
	close(gate)
	nextPiSettingsLoadPost(t, posts)()
	if a.piSetLoad != nil || a.piSet.Values["defaultModel"] != "persisted-after-save" {
		t.Fatalf("disposing the settings page stranded its reload: pending=%v model=%v", a.piSetLoad != nil, a.piSet.Values["defaultModel"])
	}
	// A completed read must allow a later explicit reload after re-entry.
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"next-visit"}`)
	a.loadPiSettings()
	nextPiSettingsLoadPost(t, posts)()
	if a.piSetLoad != nil || a.piSet.Values["defaultModel"] != "next-visit" {
		t.Fatal("re-entry could not reload settings after the previous view was disposed")
	}
}
