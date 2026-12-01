//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func piSettingsReadFixture(t *testing.T) (*app, func() func(), string) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	h, next := editorIOTestHost(t)
	a := &app{cx: h.cx, piSet: piSettingsFromRoot(nil, false),
		piSetRev: core.NewSignal(h.cx, 0), toaster: ui.NewToaster(h.cx)}
	t.Cleanup(configWrites.Wait)
	return a, next, filepath.Join(dir, "settings.json")
}

func writePiReadFixture(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestPiSettingsReadPublishesOnPost(t *testing.T) {
	a, next, path := piSettingsReadFixture(t)
	writePiReadFixture(t, path, `{"retry":{"maxRetries":7}}`)
	draft := core.NewSignal(a.cx, "unsaved-provider")
	expanded := core.NewSignal(a.cx, true)
	a.piSet.Drafts = map[string]*core.Signal[string]{"defaultProvider": draft}
	a.piSet.Expanded = map[string]*core.Signal[bool]{"group:provider": expanded}
	a.loadPiSettings()
	if !a.piSetLoading || a.piSet.Loaded {
		t.Fatal("settings read blocked the graph or published before completion")
	}
	complete := next()
	fileActionsUIBarrier(t, a, next)
	writePiReadFixture(t, path, `{"retry":{"maxRetries":9}}`)
	complete()
	if a.piSetLoading || a.piSet.RetryMax != 7 || !a.piSet.Loaded {
		t.Fatalf("read snapshot was not published: loading=%t settings=%+v", a.piSetLoading, a.piSet)
	}
	if a.piSet.Drafts["defaultProvider"] != draft || a.piSet.Expanded["group:provider"] != expanded {
		t.Fatal("background read discarded the form's draft or disclosure signals")
	}
}

func TestPiSettingsReadKeepsLatestRequest(t *testing.T) {
	for _, old := range []string{`{"retry":{"maxRetries":3}}`, `{invalid`} {
		t.Run(old, func(t *testing.T) {
			a, next, path := piSettingsReadFixture(t)
			writePiReadFixture(t, path, old)
			a.loadPiSettings()
			first := next()
			writePiReadFixture(t, path, `{"retry":{"maxRetries":9}}`)
			a.loadPiSettings()
			latest := next()
			first()
			if !a.piSetLoading {
				t.Fatal("old completion ended the latest read's busy state")
			}
			latest()
			if a.piSetLoading || a.piSet.RetryMax != 9 || a.piSetErr != "" {
				t.Fatalf("latest read lost to an old result: loading=%t error=%q retry=%d", a.piSetLoading, a.piSetErr, a.piSet.RetryMax)
			}
		})
	}
}

func TestPiSettingsReadDoesNotOverwriteNewEdit(t *testing.T) {
	a, next, path := piSettingsReadFixture(t)
	writePiReadFixture(t, path, `{"retry":{"maxRetries":3}}`)
	a.loadPiSettings()
	complete := next()
	a.setPiSetting("retry.maxRetries", 8)
	complete()
	if a.piSetLoading || a.piSet.RetryMax != 8 {
		t.Fatalf("background read overwrote a later edit: loading=%t retry=%d", a.piSetLoading, a.piSet.RetryMax)
	}
	next()()
	configWrites.Wait()
	loaded, err := readPiSettings()
	if err != nil || loaded.RetryMax != 8 || a.piSetErr != "" {
		t.Fatalf("later edit was not saved: retry=%d read error=%v save error=%q", loaded.RetryMax, err, a.piSetErr)
	}
}

func TestPiSettingsReadWaitsForPendingSave(t *testing.T) {
	a, next, path := piSettingsReadFixture(t)
	writePiReadFixture(t, path, `{"retry":{"maxRetries":3}}`)
	pending := make(chan struct{})
	a.piSet.saveDone = pending
	a.loadPiSettings()
	fileActionsUIBarrier(t, a, next)
	writePiReadFixture(t, path, `{"retry":{"maxRetries":7}}`)
	close(pending)
	next()()
	if a.piSetLoading || a.piSet.RetryMax != 7 {
		t.Fatalf("reload did not wait for the pending save: loading=%t retry=%d", a.piSetLoading, a.piSet.RetryMax)
	}
}

func TestPiSettingsAsyncReadKeepsDraft(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	t.Cleanup(configWrites.Wait)
	path := filepath.Join(dir, "settings.json")
	writePiReadFixture(t, path, `{"quietStartup":true,"defaultProvider":"disk-provider"}`)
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
	path := filepath.Join(dir, "settings.json")
	writePiReadFixture(t, path, `{"retry":{"maxRetries":9}}`)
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

func TestPiSettingsReadFailureKeepsValuesAndRetries(t *testing.T) {
	a, next, path := piSettingsReadFixture(t)
	a.piSet = piSettingsFromRoot(map[string]any{"retry": map[string]any{"maxRetries": 6}}, true)
	writePiReadFixture(t, path, `{invalid`)
	a.loadPiSettings()
	next()()
	if a.piSetLoading || a.piSetErr == "" || a.piSet.RetryMax != 6 {
		t.Fatalf("read failure discarded values or feedback: loading=%t error=%q retry=%d", a.piSetLoading, a.piSetErr, a.piSet.RetryMax)
	}
	writePiReadFixture(t, path, `{"retry":{"maxRetries":7}}`)
	a.loadPiSettings()
	next()()
	if a.piSetLoading || a.piSetErr != "" || a.piSet.RetryMax != 7 {
		t.Fatalf("read retry did not recover: loading=%t error=%q retry=%d", a.piSetLoading, a.piSetErr, a.piSet.RetryMax)
	}
}
