//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"example.com/pideck/internal/appinfo"
)

// announceCache is announcements-cache.json: the last feed read, when it
// was read, and the entries the user has opened. It keeps the dot off
// until there is something new, and shows the last news while offline.
type announceCache struct {
	Version   int            `json:"version"`
	FetchedAt string         `json:"fetchedAt,omitempty"`
	Items     []announceItem `json:"items"`
	Read      []string       `json:"read,omitempty"`
}

// announceCachePath is where the last feed read is kept.
func (a *app) announceCachePath() string {
	if a == nil || a.st == nil {
		return ""
	}
	return filepath.Join(a.st.dir, "announcements-cache.json")
}

func readAnnouncementCache(path string) *announceCache {
	if path == "" {
		return nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var cache announceCache
	if json.Unmarshal(raw, &cache) != nil || cache.Version != 1 {
		return nil
	}
	return &cache
}

func (a *app) applyAnnouncementCache(cache *announceCache) {
	a.announceRead = map[string]bool{}
	if cache == nil {
		return
	}
	a.announceItems = filterAnnouncements(cache.Items, time.Now(), appinfo.Version)
	for _, id := range cache.Read {
		if id = strings.TrimSpace(id); id != "" {
			a.announceRead[id] = true
		}
	}
	if at, err := time.Parse(time.RFC3339, cache.FetchedAt); err == nil {
		a.announceFetched = at
	}
}

var announcementWrites sync.WaitGroup

// saveAnnouncementsLocked queues a private snapshot in publication order.
// The caller holds announceMu; workers never hold it across disk I/O.
func (a *app) saveAnnouncementsLocked() <-chan struct{} {
	done := make(chan struct{})
	path := a.announceCachePath()
	if path == "" {
		close(done)
		return done
	}
	read := make([]string, 0, len(a.announceRead))
	for id := range a.announceRead {
		read = append(read, id)
	}
	sort.Strings(read)
	if len(read) > announceReadLimit {
		read = read[len(read)-announceReadLimit:]
	}
	cache := announceCache{Version: 1, Items: slices.Clone(a.announceItems), Read: read}
	if !a.announceFetched.IsZero() {
		cache.FetchedAt = a.announceFetched.Format(time.RFC3339)
	}
	previous := a.announceWriteTail
	a.announceWriteTail = done
	announcementWrites.Add(1)
	go func() {
		defer announcementWrites.Done()
		defer close(done)
		if previous != nil {
			<-previous
		}
		if err := writeAnnouncementCache(path, cache); err != nil {
			a.diagf("warn", "公告缓存保存失败：%v", err)
		}
		a.announceMu.Lock()
		if a.announceWriteTail == done {
			a.announceWriteTail = nil
		}
		a.announceMu.Unlock()
	}()
	return done
}

func writeAnnouncementCache(path string, cache announceCache) error {
	data, err := json.MarshalIndent(cache, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, data, 0o644)
}
