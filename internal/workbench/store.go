//go:build !js && !android && !ios

package workbench

// Config and session storage. The app config stays in app data while pi
// sessions live in pi's shared directory.

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// store holds the app config and the pi session directory.
type store struct {
	dir                 string // app data
	sessions            string // pi's shared session directory
	path                string // config.json
	mu                  sync.Mutex
	writeMu             sync.Mutex
	importMu            sync.Mutex
	fresh               bool // config.json did not exist when the store opened
	c                   *config
	organizationMu      sync.Mutex
	organizationWriteMu sync.Mutex
	organization        sessionOrganization
	draftMu             sync.Mutex
	draftSeq            map[string]uint64
	// metas caches the listing of each session file, keyed by path, so a
	// rescan only reads files whose size or modification time changed.
	metas map[string]metaCacheEntry
	// parses counts the session files actually read, and consumed the bytes
	// those reads took, which lets a test see the cache and the tail reads
	// doing their work.
	parses   int
	consumed int64
	// metaPath is where the listings are kept between runs, so a start
	// reads no session file at all. metaDirty marks a change not yet
	// written, and metaWriteMu keeps two writers off one temporary file.
	metaPath    string
	metaDirty   bool
	metaWriteMu sync.Mutex
}

// metaCacheEntry is one file's cached listing. Partial marks a listing
// that read only the session header, because its project was off screen.
type metaCacheEntry struct {
	Size    int64       `json:"size"`
	ModTime time.Time   `json:"mtime"`
	Meta    sessionMeta `json:"meta"`
	OK      bool        `json:"ok"`
	Partial bool        `json:"partial,omitempty"`
	// Tail is how much of the file the listing covers, so an appended file
	// is read from there instead of from the top.
	Tail parsedTail `json:"tail,omitempty"`
}

// newStore creates an isolated store for callers that need a local session
// directory, such as tests.
func newStore(dataDir string) (*store, error) {
	return newStoreWithSessions(dataDir, filepath.Join(dataDir, "sessions"))
}

// newStoreWithSessions keeps app data separate from the selected session
// directory.
func newStoreWithSessions(dataDir, sessionsDir string) (*store, error) {
	if sessionsDir == "" {
		return nil, errors.New("未配置 pi 会话目录")
	}
	s := &store{
		dir:      dataDir,
		sessions: sessionsDir,
		path:     filepath.Join(dataDir, "config.json"),
		metaPath: filepath.Join(dataDir, "session-meta-cache.json"),
		c: &config{Version: configVersion, SidebarOpen: true, Theme: "system", Titles: map[string]string{}, ScanPi: true,
			CloseToTray: true, NotifyOnDone: true, NotifyOnWaiting: true, NotifyOnlyHidden: true},
	}
	if err := os.MkdirAll(s.sessions, 0o755); err != nil {
		return nil, err
	}
	s.loadMetaCache()
	s.organization = readSessionOrganization(dataDir)
	raw, readErr := os.ReadFile(s.path)
	s.fresh = os.IsNotExist(readErr)
	if readErr == nil {
		var c config
		if json.Unmarshal(raw, &c) == nil {
			if c.Titles == nil {
				c.Titles = map[string]string{}
			}
			changed := migrateConfig(&c, raw)
			s.c = &c
			if changed {
				_ = s.save()
			}
		}
	}
	return s, nil
}
