//go:build !js && !android && !ios

package workbench

// pi owns settings.json. PiDeck reads the documented user-facing fields,
// shows pi's effective defaults for absent fields, and merges edits back into
// the latest file so unknown settings and external edits remain intact.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

type piSettings struct {
	Values   map[string]any
	Present  map[string]bool
	Drafts   map[string]*core.Signal[string]
	Expanded map[string]*core.Signal[bool]
	// These fields are a read-compatible projection retained for older callers.
	HideThinking      bool
	QuietStartup      bool
	CollapseChangelog bool
	DefaultThinking   string
	RetryEnabled      bool
	RetryMax          int
	CompactionEnabled bool
	ReserveTokens     int
	KeepRecentTokens  int
	// Loaded says settings.json was read, not just defaulted.
	Loaded bool
	// Save requests wait for the previous one without blocking the UI.
	saveDone   <-chan struct{}
	saveResult *piSettingsSaveResult
}

// The worker publishes its last successful baseline before closing saveDone.
// Later requests can include failed edits without waiting for a UI callback.
type piSettingsSaveResult struct {
	persisted piSettings
}

// A load owns its completion until an edit or another source supersedes it.
type piSettingsLoad struct {
	path string
}

// piSettingsPath is pi's settings file.
func piSettingsPath() string {
	dir := piConfigDir()
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, "settings.json")
}

func piSettingsFromRoot(root map[string]any, loaded bool) piSettings {
	settings := piSettings{Values: map[string]any{}, Present: map[string]bool{}, Loaded: loaded}
	for _, spec := range piSettingSpecs() {
		if value, ok := piLookup(root, spec.Path); ok {
			settings.Values[spec.Path] = value
			settings.Present[spec.Path] = true
		} else {
			settings.Values[spec.Path] = piDefaultValue(spec)
		}
	}
	return syncLegacyPiSettings(settings)
}

func syncLegacyPiSettings(settings piSettings) piSettings {
	get := func(path string) any { return settings.Values[path] }
	settings.HideThinking, _ = get("hideThinkingBlock").(bool)
	settings.QuietStartup, _ = get("quietStartup").(bool)
	settings.CollapseChangelog, _ = get("collapseChangelog").(bool)
	settings.DefaultThinking, _ = get("defaultThinkingLevel").(string)
	settings.RetryEnabled, _ = get("retry.enabled").(bool)
	settings.RetryMax = intField(get("retry.maxRetries"))
	settings.CompactionEnabled, _ = get("compaction.enabled").(bool)
	settings.ReserveTokens = intField(get("compaction.reserveTokens"))
	settings.KeepRecentTokens = intField(get("compaction.keepRecentTokens"))
	return settings
}

// readPiSettings reads every stable, user-facing field in pi's schema. A
// missing field is represented by its built-in default in Values.
func readPiSettings() (piSettings, error) {
	return readPiSettingsFile(piSettingsPath())
}

func readPiSettingsFile(path string) (piSettings, error) {
	if path == "" {
		return piSettingsFromRoot(nil, false), fmt.Errorf("找不到 pi 的配置目录")
	}
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return piSettingsFromRoot(nil, false), nil
	}
	if err != nil {
		return piSettingsFromRoot(nil, false), err
	}
	var root map[string]any
	if err := json.Unmarshal(raw, &root); err != nil {
		return piSettingsFromRoot(nil, false), fmt.Errorf("settings.json 不是有效的 JSON：%w", err)
	}
	if root == nil {
		root = map[string]any{}
	}
	return piSettingsFromRoot(root, true), nil
}

func piSettingsValuesEqual(a, b piSettings) bool {
	if len(a.Values) != len(b.Values) {
		return false
	}
	for key, value := range a.Values {
		if !piValueEqual(value, b.Values[key]) {
			return false
		}
	}
	return true
}

func clonePiSettings(in piSettings) piSettings {
	out := in
	out.Values = piCloneSettingsValues(in.Values)
	out.Present = mapsClone(in.Present)
	return out
}

func mapsClone(in map[string]bool) map[string]bool {
	if in == nil {
		return nil
	}
	out := make(map[string]bool, len(in))
	for key, value := range in {
		out[key] = value
	}
	return out
}

// savePiSettings merges the changed values into the latest file. Missing
// concrete-default fields are materialized on any save; fields that have no
// literal default stay absent. Existing values written by another process win
// unless this edit changed that same field.
func savePiSettings(before, settings piSettings) error {
	piSettingsFileMu.Lock()
	defer piSettingsFileMu.Unlock()
	settings = legacyPiEdits(before, settings)
	path := piSettingsPath()
	if path == "" {
		return fmt.Errorf("找不到 pi 的配置目录")
	}
	root := map[string]any{}
	if raw, err := os.ReadFile(path); err == nil {
		if err := json.Unmarshal(raw, &root); err != nil {
			return fmt.Errorf("settings.json 不是有效的 JSON：%w", err)
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	if root == nil {
		root = map[string]any{}
	}
	for _, spec := range piSettingSpecs() {
		current, hasCurrent := settings.Values[spec.Path]
		previous, hadPrevious := before.Values[spec.Path]
		_, exists := piLookup(root, spec.Path)
		if !hasCurrent {
			if hadPrevious {
				piDelete(root, spec.Path)
			}
			continue
		}
		if !hadPrevious {
			previous = piDefaultValue(spec)
		}
		if !piValueEqual(current, previous) {
			piStore(root, spec.Path, piClone(current))
			continue
		}
		if spec.Materialize && !exists {
			piStore(root, spec.Path, piClone(current))
		}
	}
	data, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, append(data, '\n'), 0o600)
}

func legacyPiEdits(before, settings piSettings) piSettings {
	settings = clonePiSettings(settings)
	if settings.Values == nil {
		settings.Values = map[string]any{}
	}
	fields := []struct {
		path string
		old  any
		new  any
	}{
		{"hideThinkingBlock", before.HideThinking, settings.HideThinking},
		{"quietStartup", before.QuietStartup, settings.QuietStartup},
		{"collapseChangelog", before.CollapseChangelog, settings.CollapseChangelog},
		{"defaultThinkingLevel", before.DefaultThinking, settings.DefaultThinking},
		{"retry.enabled", before.RetryEnabled, settings.RetryEnabled},
		{"retry.maxRetries", before.RetryMax, settings.RetryMax},
		{"compaction.enabled", before.CompactionEnabled, settings.CompactionEnabled},
		{"compaction.reserveTokens", before.ReserveTokens, settings.ReserveTokens},
		{"compaction.keepRecentTokens", before.KeepRecentTokens, settings.KeepRecentTokens},
	}
	for _, field := range fields {
		if !piValueEqual(field.old, field.new) {
			if _, exists := settings.Values[field.path]; exists || before.Values == nil {
				settings.Values[field.path] = field.new
			}
		}
	}
	return syncLegacyPiSettings(settings)
}

func (a *app) loadPiSettings() {
	path := piSettingsPath()
	if a.piSetLoad != nil && a.piSetLoad.path == path {
		return
	}
	request := &piSettingsLoad{path: path}
	a.piSetLoad = request
	pending, cx := a.piSet.saveDone, a.cx
	ctx := a.lifetime
	if ctx == nil {
		ctx = cx.Context()
	}
	a.piSetRev.Update(func(n int) int { return n + 1 })
	go func() {
		// Reload the persisted baseline only after queued optimistic edits finish.
		if pending != nil {
			select {
			case <-pending:
			case <-ctx.Done():
				return
			}
		}
		s, err := readPiSettingsFile(path)
		cx.Post(func() {
			if a.piSetLoad != request {
				return
			}
			a.piSetLoad = nil
			defer a.piSetRev.Update(func(n int) int { return n + 1 })
			if piSettingsPath() != path {
				return
			}
			// A failed save still owns the desired values and its retry baseline.
			// Waiting for its channel also makes the worker's result safe to read.
			if result := a.piSet.saveResult; pending != nil && result != nil && result.persisted.Values != nil &&
				!piSettingsValuesEqual(result.persisted, a.piSet) {
				return
			}
			if err != nil {
				a.piSetErr = err.Error()
			} else {
				s.Drafts, s.Expanded = a.piSet.Drafts, a.piSet.Expanded
				a.piSet, a.piSetErr = s, ""
			}
		})
	}()
}

func (a *app) piSettingValue(path string) any {
	if a.piSetRev != nil {
		a.piSetRev.Get()
	}
	if value, ok := a.piSet.Values[path]; ok {
		return value
	}
	if spec, ok := piSettingSpecByPath(path); ok {
		return piDefaultValue(spec)
	}
	return nil
}

func (a *app) setPiSetting(path string, value any) {
	a.updatePiSettings(func(settings *piSettings) {
		if settings.Values == nil {
			settings.Values = map[string]any{}
		}
		settings.Values[path] = piClone(value)
		if settings.Present == nil {
			settings.Present = map[string]bool{}
		}
		settings.Present[path] = true
	})
}

func (a *app) resetPiSetting(path string) {
	a.updatePiSettings(func(settings *piSettings) {
		delete(settings.Values, path)
		delete(settings.Present, path)
	})
}

// updatePiSettings saves optimistic edits in order, retrying failed changes
// against the last successful baseline while preserving later file edits.
func (a *app) updatePiSettings(fn func(*piSettings)) {
	before := a.piSet
	settings := clonePiSettings(before)
	if settings.Values == nil {
		settings.Values = map[string]any{}
	}
	fn(&settings)
	settings = legacyPiEdits(before, settings)
	if piSettingsValuesEqual(before, settings) && a.piSetErr == "" {
		return
	}
	done := make(chan struct{})
	result := &piSettingsSaveResult{}
	settings.saveDone, settings.saveResult = done, result
	a.piSetLoad = nil
	a.piSet, a.piSetErr = syncLegacyPiSettings(settings), ""
	a.piSetRev.Update(func(n int) int { return n + 1 })
	configWrites.Add(1)
	go func() {
		defer configWrites.Done()
		defer close(done)
		if before.saveDone != nil {
			<-before.saveDone
		}
		baseline := before
		if before.saveResult != nil {
			baseline = before.saveResult.persisted
		}
		err := savePiSettings(baseline, settings)
		result.persisted = baseline
		if err == nil {
			result.persisted = settings
		}
		result.persisted.saveDone, result.persisted.saveResult = nil, nil
		a.cx.Post(func() {
			if a.piSet.saveDone == done {
				if err != nil {
					a.piSetErr = err.Error()
				} else {
					a.piSet.Loaded = true
				}
				a.piSetRev.Update(func(n int) int { return n + 1 })
			}
			if err != nil {
				a.toast(ui.ToastError, "保存 pi 设置失败", err.Error())
			}
		})
	}()
}
