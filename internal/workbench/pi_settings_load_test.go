//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func piSettingsLoadTestApp(t *testing.T) (*app, <-chan func()) {
	t.Helper()
	posts := make(chan func(), 16)
	cx := core.NewRoot(core.RootOptions{CheckCommits: true, Post: func(fn func()) { posts <- fn }})
	t.Cleanup(cx.Dispose)
	t.Cleanup(configWrites.Wait)
	return &app{cx: cx, piSet: piSettingsFromRoot(nil, false), piSetRev: core.NewSignal(cx, 0)}, posts
}

func nextPiSettingsLoadPost(t *testing.T, posts <-chan func()) func() {
	t.Helper()
	select {
	case fn := <-posts:
		return fn
	case <-time.After(5 * time.Second):
		t.Fatal("pi settings worker did not post its result within 5s")
		return nil
	}
}

func writePiSettingsLoadFile(t *testing.T, dir, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestPiSettingsLoadPublishesOnPost(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"loaded","quietStartup":true}`)
	a, posts := piSettingsLoadTestApp(t)
	a.piSetErr = "previous notice"
	draft := a.piDraft(a.cx, "defaultModel", "")
	expanded := a.piSettingExpanded(a.cx, "group:test", true)
	a.loadPiSettings()
	if a.piSet.Loaded || a.piSet.QuietStartup || a.piSetErr != "previous notice" || a.piSetLoad == nil || a.piSetRev.GetUntracked() != 1 {
		t.Fatal("loadPiSettings published synchronously instead of waiting for Post")
	}
	result := nextPiSettingsLoadPost(t, posts)
	if a.piSet.Loaded {
		t.Fatal("worker changed settings before its Post was delivered")
	}
	// The graph must publish the worker snapshot even if the file changes again.
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"after"}`)
	result()
	if a.piSetLoad != nil || !a.piSet.Loaded || !a.piSet.QuietStartup || a.piSet.DefaultThinking != "medium" || a.piSet.Values["defaultModel"] != "loaded" || a.piSetErr != "" || a.piSetRev.GetUntracked() != 2 {
		t.Fatalf("posted settings = %+v, error=%q, revision=%d", a.piSet, a.piSetErr, a.piSetRev.GetUntracked())
	}
	if a.piSet.Drafts["defaultModel"] != draft || a.piSet.Expanded["group:test"] != expanded {
		t.Fatal("load replaced the existing draft or accordion signals")
	}
}

func TestPiSettingsLoadCoalescesPendingReads(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"first"}`)
	a, posts := piSettingsLoadTestApp(t)
	a.loadPiSettings()
	first := nextPiSettingsLoadPost(t, posts)
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"second"}`)
	a.loadPiSettings()
	a.loadPiSettings()
	first()
	if a.piSet.Values["defaultModel"] != "first" || a.piSetRev.GetUntracked() != 2 {
		t.Fatal("duplicate calls invalidated the pending read")
	}
	a.loadPiSettings()
	nextPiSettingsLoadPost(t, posts)()
	if a.piSet.Values["defaultModel"] != "second" || a.piSetRev.GetUntracked() != 4 {
		t.Fatal("completed read prevented a later explicit reload")
	}
}

func TestPiSettingsLoadWaitsForSaveBeforeReading(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	writePiSettingsLoadFile(t, dir, "{")
	a, posts := piSettingsLoadTestApp(t)
	done := make(chan struct{})
	defer func() {
		if !channelClosed(done) {
			close(done)
		}
	}()
	a.piSet = piSettingsFromRoot(map[string]any{"defaultModel": "optimistic"}, false)
	a.piSet.saveDone = done
	a.piSet.saveResult = &piSettingsSaveResult{}
	a.loadPiSettings()
	if a.piSet.Values["defaultModel"] != "optimistic" || a.piSet.saveDone != done || a.piSet.Loaded {
		t.Fatal("pending reload replaced optimistic state or its save guard")
	}
	// The writer's close is the handoff: the file is unreadable before it.
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"persisted","quietStartup":true}`)
	close(done)
	nextPiSettingsLoadPost(t, posts)()
	if !a.piSet.Loaded || a.piSet.Values["defaultModel"] != "persisted" || !a.piSet.QuietStartup || a.piSetErr != "" {
		t.Fatalf("reload did not read the completed save: %+v, error=%q", a.piSet, a.piSetErr)
	}
}

func TestPiSettingsLoadDefaultsAndErrors(t *testing.T) {
	for _, kind := range []string{"missing", "invalid-json", "directory"} {
		t.Run(kind, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_PI_CONFIG", dir)
			switch kind {
			case "invalid-json":
				writePiSettingsLoadFile(t, dir, "{")
			case "directory":
				if err := os.Mkdir(filepath.Join(dir, "settings.json"), 0o700); err != nil {
					t.Fatal(err)
				}
			}
			a, posts := piSettingsLoadTestApp(t)
			a.piSet = piSettingsFromRoot(map[string]any{"defaultModel": "kept"}, true)
			done := make(chan struct{})
			close(done)
			result := &piSettingsSaveResult{persisted: clonePiSettings(a.piSet)}
			a.piSet.saveDone, a.piSet.saveResult = done, result
			a.loadPiSettings()
			nextPiSettingsLoadPost(t, posts)()
			if kind == "missing" {
				if a.piSet.Loaded || a.piSetErr != "" || a.piSet.DefaultThinking != "medium" || a.piSet.Values["defaultModel"] != "" {
					t.Fatalf("missing settings did not publish defaults: %+v, error=%q", a.piSet, a.piSetErr)
				}
			} else if !a.piSet.Loaded || a.piSet.Values["defaultModel"] != "kept" || a.piSetErr == "" || a.piSet.saveDone != done || a.piSet.saveResult != result {
				t.Fatalf("read failure lost previous settings/error/save queue: %+v, error=%q", a.piSet, a.piSetErr)
			}
			if kind == "invalid-json" && !strings.Contains(a.piSetErr, "settings.json 不是有效的 JSON") {
				t.Fatalf("JSON read error = %q", a.piSetErr)
			}
			if a.piSetRev.GetUntracked() != 2 {
				t.Fatalf("read revision = %d, want 2", a.piSetRev.GetUntracked())
			}
			if kind == "invalid-json" {
				writePiSettingsLoadFile(t, dir, `{"defaultModel":"recovered"}`)
				a.loadPiSettings()
				nextPiSettingsLoadPost(t, posts)()
				if a.piSetLoad != nil || a.piSetErr != "" || a.piSet.Values["defaultModel"] != "recovered" {
					t.Fatalf("read retry did not recover: loaded=%v settings=%+v error=%q", a.piSetLoad == nil, a.piSet, a.piSetErr)
				}
			}
		})
	}
}

func TestPiSettingsLoadCannotReplaceOptimisticSaveQueue(t *testing.T) {
	for _, broken := range []bool{false, true} {
		name := "old-success"
		if broken {
			name = "old-error"
		}
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_PI_CONFIG", dir)
			body := `{"defaultModel":"original","unknown":"kept"}`
			if broken {
				body = "{"
			}
			writePiSettingsLoadFile(t, dir, body)
			a, posts := piSettingsLoadTestApp(t)
			a.loadPiSettings()
			old := nextPiSettingsLoadPost(t, posts)
			writePiSettingsLoadFile(t, dir, `{"defaultModel":"original","unknown":"kept"}`)
			a.setPiSetting("defaultModel", "chosen")
			a.setPiSetting("retry.maxRetries", 9)
			done, result := a.piSet.saveDone, a.piSet.saveResult
			revision := a.piSetRev.GetUntracked()
			old()
			if a.piSet.Values["defaultModel"] != "chosen" || a.piSet.RetryMax != 9 || a.piSet.saveDone != done || a.piSet.saveResult != result || a.piSetRev.GetUntracked() != revision || a.piSetErr != "" {
				t.Fatalf("old read replaced optimistic values/save queue: %+v, error=%q", a.piSet, a.piSetErr)
			}
			configWrites.Wait()
			nextPiSettingsLoadPost(t, posts)()
			nextPiSettingsLoadPost(t, posts)()
			root := readPiRetryRoot(t, filepath.Join(dir, "settings.json"))
			count, _ := piLookup(root, "retry.maxRetries")
			if root["defaultModel"] != "chosen" || count != float64(9) || root["unknown"] != "kept" || !a.piSet.Loaded {
				t.Fatalf("queued saves after stale read = %+v, loaded=%v", root, a.piSet.Loaded)
			}
		})
	}
}

func TestPiSettingsLoadRejectsPreviousSource(t *testing.T) {
	for _, oldFirst := range []bool{false, true} {
		name := "latest-first"
		if oldFirst {
			name = "old-first"
		}
		t.Run(name, func(t *testing.T) {
			oldDir, latestDir := t.TempDir(), t.TempDir()
			oldBody := "{"
			if oldFirst {
				oldBody = `{"defaultModel":"stale"}`
			}
			writePiSettingsLoadFile(t, oldDir, oldBody)
			writePiSettingsLoadFile(t, latestDir, `{"defaultModel":"latest"}`)
			t.Setenv("PIDECK_V2_PI_CONFIG", oldDir)
			a, posts := piSettingsLoadTestApp(t)
			a.loadPiSettings()
			old := nextPiSettingsLoadPost(t, posts)
			t.Setenv("PIDECK_V2_PI_CONFIG", latestDir)
			a.loadPiSettings()
			latest := nextPiSettingsLoadPost(t, posts)
			if oldFirst {
				old()
				if a.piSet.Loaded || a.piSetErr != "" || a.piSetLoad == nil || a.piSetRev.GetUntracked() != 2 {
					t.Fatal("previous source published while the latest read was pending")
				}
			}
			latest()
			if !oldFirst {
				old()
			}
			if a.piSet.Values["defaultModel"] != "latest" || a.piSetErr != "" || a.piSetLoad != nil || a.piSetRev.GetUntracked() != 3 {
				t.Fatalf("previous source replaced latest settings: %+v, error=%q, revision=%d", a.piSet, a.piSetErr, a.piSetRev.GetUntracked())
			}
		})
	}
}

func TestPiSettingsLoadStaleEditReadCannotClearNewerReload(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"original"}`)
	a, posts := piSettingsLoadTestApp(t)
	a.loadPiSettings()
	old := nextPiSettingsLoadPost(t, posts)
	a.setPiSetting("defaultModel", "edited")
	configWrites.Wait()
	nextPiSettingsLoadPost(t, posts)()
	a.loadPiSettings()
	latest := nextPiSettingsLoadPost(t, posts)
	request := a.piSetLoad
	revision := a.piSetRev.GetUntracked()
	old()
	if a.piSetLoad != request || a.piSetRev.GetUntracked() != revision || a.piSet.Values["defaultModel"] != "edited" {
		t.Fatal("pre-edit read replaced state or cleared the newer load guard")
	}
	latest()
	if a.piSetLoad != nil || a.piSet.Values["defaultModel"] != "edited" || a.piSetRev.GetUntracked() != revision+1 {
		t.Fatal("latest reload was discarded after the old result arrived")
	}
}

func TestPiSettingsLoadKeepsFocusedDraft(t *testing.T) {
	for _, path := range []string{"defaultProvider", "retry.maxRetries"} {
		t.Run(path, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_PI_CONFIG", dir)
			writePiSettingsLoadFile(t, dir, `{"quietStartup":true}`)
			spec, ok := piSettingSpecByPath(path)
			if !ok {
				t.Fatal("setting not found:", path)
			}
			screen, a := piHelpRowScreen(t, spec, 420)
			release := holdFormCompletion(t, screen, a, a.loadPiSettings)
			id := "id:" + piSettingID(path)
			screen.Clear(id)
			screen.Type(id, "17")
			before := screen.Find(id).ID
			release()
			if !a.piSet.QuietStartup || !a.piSet.Loaded {
				t.Fatal("controlled load did not publish its settings")
			}
			if field := screen.Find(id); field.ID != before || !field.Focused || field.Text != "17" {
				t.Fatalf("load interrupted draft: id=%v want=%v focus=%v text=%q", field.ID, before, field.Focused, field.Text)
			}
			screen.Key("8")
			if field := screen.Find(id); field.Text != "178" || !field.Focused {
				t.Fatalf("load interrupted subsequent typing: focus=%v text=%q", field.Focused, field.Text)
			}
		})
	}
}

func TestPiSettingsLoadDropsChangedSourceWithoutReload(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"old"}`)
	a, posts := piSettingsLoadTestApp(t)
	a.loadPiSettings()
	old := nextPiSettingsLoadPost(t, posts)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	old()
	if a.piSet.Loaded || a.piSetLoad != nil || a.piSetRev.GetUntracked() != 2 || a.piSet.Values["defaultModel"] != "" {
		t.Fatal("read published after its configuration source changed")
	}
}

func TestPiSettingsAsyncReadKeepsDraft(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	t.Cleanup(configWrites.Wait)
	writePiSettingsLoadFile(t, dir, `{"quietStartup":true,"defaultProvider":"disk-provider"}`)
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, piSet: piSettingsFromRoot(nil, false), piSetRev: core.NewSignal(cx, 0)}
		return a.settingsPi()
	}, nsgotest.Size(960, 740), nsgotest.Idiom(core.IdiomDesktop))
	id := "id:" + piSettingID("defaultProvider")
	screen.WaitFor(id, 5*time.Second)
	screen.Type(id, "draft-provider")
	before := screen.Find(id).ID
	complete := holdFormCompletion(t, screen, a, a.loadPiSettings)
	if screen.Enabled("id:pi-settings-reload") {
		t.Fatal("reload button remains enabled while reading settings")
	}
	complete()
	field := screen.Find(id)
	if !screen.Enabled("id:pi-settings-reload") || field.ID != before || field.Text != "draft-provider" || !field.Focused {
		t.Fatalf("settings reload interrupted the input: id=%v want=%v text=%q focused=%t", field.ID, before, field.Text, field.Focused)
	}
	if !a.piSet.QuietStartup || a.piSet.Values["defaultProvider"] != "disk-provider" {
		t.Fatalf("settings reload did not publish the file: %+v", a.piSet)
	}
	screen.Screenshot("ui-audit/pi-settings-async-read")
}

func TestPiSettingsReadKeepsInvalidNumberDraft(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	writePiSettingsLoadFile(t, dir, `{"retry":{"maxRetries":9}}`)
	spec, ok := piSettingSpecByPath("retry.maxRetries")
	if !ok {
		t.Fatal("retry setting missing")
	}
	screen, a := piHelpRowScreen(t, spec, 420)
	id := "id:" + piSettingID(spec.Path)
	screen.Clear(id)
	screen.Type(id, "1.5")
	before := screen.Find(id).ID
	complete := holdFormCompletion(t, screen, a, a.loadPiSettings)
	complete()
	if !screen.Find(id).Focused {
		t.Fatal("reload moved focus away from the numeric draft")
	}
	screen.Submit(id)
	field := screen.Find(id)
	if field.ID != before || field.Text != "1.5" || a.piSet.RetryMax != 9 {
		t.Fatalf("reload lost an invalid numeric draft: id=%v want=%v text=%q focused=%t retry=%d", field.ID, before, field.Text, field.Focused, a.piSet.RetryMax)
	}
	if !screen.Exists("id:" + piSettingID(spec.Path) + "-error") {
		t.Fatal("invalid draft could not report its error after reload")
	}
}
