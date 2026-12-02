//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"strings"
	"time"

	"example.com/pideck/internal/crashlog"
	"github.com/nsgo-dev/nsgo/core"
)

type appStoreResult struct {
	dir           string
	store         *store
	err           error
	favorites     []favoriteEntry
	tasks         *tasksFile
	announcements *announceCache
	extensions    startupExtensionPaths
	notifications []notificationRecord
	customSound   []byte
	brand         brandImage
	crash         startupCrash
}

type startupCrash struct {
	path string
	at   time.Time
}

func prepareAppStore(dir string) *appStoreResult {
	st, err := newStore(dir)
	result := &appStoreResult{dir: dir, store: st, err: err}
	if err == nil {
		result.favorites = readFavorites(filepath.Join(st.dir, "favorites.json"))
		result.tasks = readTasksFile(filepath.Join(st.dir, "tasks.json"))
		result.announcements = readAnnouncementCache(filepath.Join(st.dir, "announcements-cache.json"))
		result.extensions = prepareStartupExtensions(st.dir)
		result.notifications = readNotificationHistory(filepath.Join(st.dir, "notifications.yaml"))
		result.crash.path, result.crash.at, _ = crashlog.Latest(st.dir)
		cfg := st.config()
		if cfg.LogoCustomImage != "" {
			result.brand, _ = decodeBrandImage(cfg.LogoCustomImage)
		}
		if name := strings.TrimSpace(cfg.SoundCustom); name != "" {
			result.customSound = readCustomSound(st.dir, name)
			if len(result.customSound) == 0 {
				st.edit(func(c *config) { c.SoundCustom = "" })
			}
		}
	}
	return result
}

func appDataDir(cx *core.Scope) string {
	if custom := os.Getenv("PIDECK_V2_HOME"); custom != "" {
		return custom
	}
	return cx.DataDir()
}

func loadAppStore(cx *core.Scope, dir string, after func(*appStoreResult)) {
	ctx := cx.Context()
	go func() {
		if ctx.Err() != nil {
			return
		}
		result := prepareAppStore(dir)
		if ctx.Err() != nil {
			return
		}
		cx.Post(func() {
			if ctx.Err() == nil {
				after(result)
			}
		})
	}()
}
