//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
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

// saveAnnouncementsLocked writes the feed and the read marks. The caller
// holds announceMu.
func (a *app) saveAnnouncementsLocked() {
	path := a.announceCachePath()
	if path == "" {
		return
	}
	read := make([]string, 0, len(a.announceRead))
	for id := range a.announceRead {
		read = append(read, id)
	}
	sort.Strings(read)
	if len(read) > announceReadLimit {
		read = read[len(read)-announceReadLimit:]
	}
	cache := announceCache{Version: 1, Items: a.announceItems, Read: read}
	if !a.announceFetched.IsZero() {
		cache.FetchedAt = a.announceFetched.Format(time.RFC3339)
	}
	data, err := json.MarshalIndent(cache, "", "  ")
	if err != nil {
		return
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return
	}
	_ = os.Rename(tmp, path)
}
