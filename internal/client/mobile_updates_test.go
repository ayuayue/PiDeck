package client

import (
	"errors"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobilePackagedVersionIsUsed(t *testing.T) {
	if version := core.App().Version; version != "" && mobileAppVersion() != version {
		t.Fatalf("displayed mobile version = %q, packaged version = %q", mobileAppVersion(), version)
	}
}

func TestMobileUpdateSettingsShowsCheckFailure(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("headless updater backend")
	}
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a := newMobileApp(cx)
		a.settingsOpen.Set(true)
		return a.settingsSheet()
	}, nsgotest.Size(390, 800), nsgotest.UpdaterState(core.UpdaterState{Managed: core.UpdaterSelf}))
	screen.Update = func(bool) core.UpdateCheck { return core.UpdateCheck{Err: errors.New("offline")} }
	screen.WaitFor("id:mobile-check-updates", 5*time.Second)
	screen.Press("id:mobile-check-updates")
	if len(screen.UpdateChecks) != 1 || len(screen.Alerts()) != 1 || screen.Alerts()[0].Message == "" {
		t.Fatalf("failed check must explain its result: checks=%v alerts=%+v", screen.UpdateChecks, screen.Alerts())
	}
	if len(screen.Installs) != 0 || len(screen.OpenedURLs) != 0 {
		t.Fatal("failed check opened an installer or unrelated download page")
	}
}

func TestMobileUpdateUnavailableAndActiveStates(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("headless updater state fixture")
	}
	for _, tt := range []struct {
		name     string
		state    core.UpdaterState
		progress bool
		activity bool
	}{
		{"development", core.UpdaterState{Managed: core.UpdaterDevelopment}, false, false},
		{"unsupported", core.UpdaterState{Managed: core.UpdaterUnavailable}, false, false},
		{"downloading", core.UpdaterState{Managed: core.UpdaterSelf, Phase: core.UpdateDownloading, Loaded: 50, Total: 100}, true, false},
		{"downloading-unknown-size", core.UpdaterState{Managed: core.UpdaterSelf, Phase: core.UpdateDownloading}, false, true},
		{"installing", core.UpdaterState{Managed: core.UpdaterSelf, Phase: core.UpdateInstalling}, false, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				return newMobileApp(cx).appAccessSection(cx, false)
			}, nsgotest.Size(390, 800), nsgotest.UpdaterState(tt.state))
			if !screen.Find("id:mobile-check-updates").Props.Disabled {
				t.Fatal("unsupported or active updater allowed a second check")
			}
			if screen.Find("id:mobile-update-status").Text == "" {
				t.Fatal("missing explanation of update availability")
			}
			if got := screen.Exists("id:mobile-update-progress"); got != tt.progress {
				t.Fatalf("download progress presence=%v, want %v", got, tt.progress)
			}
			if got := screen.Exists("id:mobile-update-activity"); got != tt.activity {
				t.Fatalf("indeterminate progress presence=%v, want %v", got, tt.activity)
			}
		})
	}
}

func TestMobileUpdateEntryBeforeConnection(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("update backend answers are supplied by the headless driver")
	}
	t.Setenv("PIDECK_V2_MOBILE", "1")
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	app := nsgotest.Start(t, Root, nsgotest.Size(420, 860),
		nsgotest.UpdaterState(core.UpdaterState{Managed: core.UpdaterSelf, AutomaticChecks: true}))
	app.WaitFor("id:mobile-check-updates", 5*time.Second)
	app.Update = func(background bool) core.UpdateCheck {
		if background {
			t.Error("manual update check ran in the background")
		}
		return core.UpdateCheck{App: "PiDeck", Current: "2.0.0", Version: "2.1.0", URL: "https://example.test/release"}
	}
	app.Press("id:mobile-check-updates")
	if len(app.UpdateChecks) != 1 || len(app.Alerts()) != 1 {
		t.Fatalf("manual check: checks=%v alerts=%+v", app.UpdateChecks, app.Alerts())
	}
	app.Answer(1)
	if len(app.OpenedURLs) != 0 || len(app.Installs) != 0 {
		t.Fatal("declining an update started installation")
	}
}
