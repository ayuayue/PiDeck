//go:build !js && !android && !ios

package workbench

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"
)

const (
	modelOptionsCacheDir      = "model-options-cache"
	modelOptionsCacheVersion  = 1
	modelOptionsCacheMaxBytes = modelOptionsMaxBytes + 1024
)

// This projection contains model capabilities only. pi owns the registry,
// credentials and the model and thinking selections of running sessions.
type modelOptionsSnapshot struct {
	Version int           `json:"version"`
	Models  []modelOption `json:"models"`
	Checked time.Time     `json:"checked"`
}

func modelOptionsCachePath(dataDir, configDir, dir string) string {
	key := sha256.Sum256([]byte(pathKey(configDir) + "\x00" + dir))
	return filepath.Join(dataDir, modelOptionsCacheDir, fmt.Sprintf("%x.json", key))
}

func readModelOptionsCache(path string) modelOptionsSnapshot {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > modelOptionsCacheMaxBytes {
		return modelOptionsSnapshot{}
	}
	file, err := os.Open(path)
	if err != nil {
		return modelOptionsSnapshot{}
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, modelOptionsCacheMaxBytes+1))
	var snapshot modelOptionsSnapshot
	if err != nil || len(raw) > modelOptionsCacheMaxBytes || json.Unmarshal(raw, &snapshot) != nil ||
		snapshot.Version != modelOptionsCacheVersion || snapshot.Checked.IsZero() || !validModelOptions(snapshot.Models) {
		return modelOptionsSnapshot{}
	}
	return snapshot
}

func writeModelOptionsCache(path string, snapshot modelOptionsSnapshot) error {
	raw, err := json.Marshal(snapshot)
	if err != nil {
		return err
	}
	if len(raw) > modelOptionsCacheMaxBytes {
		return errors.New("model options cache exceeds size limit")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return writeFileAtomic(path, raw, 0o600)
}

func (a *app) restoreModelOptions(dir, cachePath string, entry *modelOptionsState) {
	entry.cacheRead = true
	a.setModelOptionsBusy(dir, entry, true)
	go func() {
		snapshot := readModelOptionsCache(cachePath)
		a.cx.Post(func() {
			a.setModelOptionsBusy(dir, entry, false)
			if !snapshot.Checked.IsZero() {
				entry.items, entry.checked = snapshot.Models, snapshot.Checked
				a.publishModelOptions(dir, entry)
			}
			a.requestModelOptions(dir, false, false)
		})
	}()
}
