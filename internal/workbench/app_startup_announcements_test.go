//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestAppStartupUsesPreparedAnnouncements(t *testing.T) {
	for _, kind := range []string{"valid", "invalid-json", "unknown-version", "missing"} {
		t.Run(kind, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_HOME", dir)
			fakeProviders(t)
			st, err := newStore(dir)
			if err != nil {
				t.Fatal(err)
			}
			st.edit(func(c *config) { c.ScanPi, c.AutoModelCatalog = false, false })
			path := filepath.Join(dir, "announcements-cache.json")
			now := time.Now().Truncate(time.Second)
			cache := announceCache{Version: 1, FetchedAt: now.Format(time.RFC3339), Read: []string{" kept ", ""}, Items: []announceItem{
				{ID: "kept", Title: "Cached news", Level: announceInfo, Category: announceNotice, PublishedAt: now.Add(-time.Hour).Format(time.RFC3339), EffectiveUntil: now.Add(time.Hour).Format(time.RFC3339)},
				{ID: "expired", Title: "Expired news", Level: announceInfo, Category: announceNotice, PublishedAt: now.Add(-2 * time.Hour).Format(time.RFC3339), EffectiveUntil: now.Add(-time.Hour).Format(time.RFC3339)},
			}}
			if kind != "missing" {
				if kind == "unknown-version" {
					cache.Version = 99
				}
				raw, err := json.Marshal(cache)
				if err != nil {
					t.Fatal(err)
				}
				if kind == "invalid-json" {
					raw = []byte("not json")
				}
				if err := os.WriteFile(path, raw, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			h, next := editorIOTestHost(t)
			var prepared *appStoreResult
			loadAppStore(h.cx, dir, func(value *appStoreResult) { prepared = value })
			publish := next()
			if kind != "missing" {
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
			}
			publish()
			var a *app
			_ = nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newAppWithStore(cx, prepared)
				return core.Text{Content: "Prepared announcement cache"}
			})
			t.Cleanup(func() {
				closeAllPi()
				configWrites.Wait()
				sessionDraftWrites.Wait()
				a.closeDiag()
			})
			items, read := a.announceList(), a.announceReadSet()
			if kind == "valid" {
				if len(items) != 1 || items[0].ID != "kept" || !read["kept"] || !a.announceFetched.Equal(now) || a.announceUnread() != 0 {
					t.Fatalf("startup reread or lost the prepared announcement cache: items=%+v read=%v fetched=%v", items, read, a.announceFetched)
				}
			} else if len(items) != 0 || len(read) != 0 || !a.announceFetched.IsZero() {
				t.Fatalf("unusable announcement cache did not degrade to empty: items=%+v read=%v", items, read)
			}
		})
	}
}
