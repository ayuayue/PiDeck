//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

const piRetryOriginal = `{"defaultModel":"original","quietStartup":false,"retry":{"maxRetries":7},"unknown":{"keep":true}}`

func piRetryFixture(t *testing.T) (*nsgotest.App, *app, string) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	t.Cleanup(configWrites.Wait)
	path := filepath.Join(dir, "settings.json")
	if err := os.WriteFile(path, []byte(piRetryOriginal), 0o600); err != nil {
		t.Fatal(err)
	}
	settings, err := readPiSettings()
	if err != nil {
		t.Fatal(err)
	}
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, piSet: settings, piSetRev: core.NewSignal(cx, 0), toaster: ui.NewToaster(cx)}
		return core.Dynamic(func(*core.Scope) core.Node { return a.piSettingsGroup() })
	}, nsgotest.Size(1000, 800))
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	return screen, a, path
}

func restorePiRetryFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func readPiRetryRoot(t *testing.T, path string) map[string]any {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var root map[string]any
	if err := json.Unmarshal(raw, &root); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestPiSettingsFailedSameValueCanRetry(t *testing.T) {
	for _, kind := range []string{"text", "number", "reset", "button"} {
		t.Run(kind, func(t *testing.T) {
			screen, a, path := piRetryFixture(t)
			change := func() {
				switch kind {
				case "number":
					a.setPiSetting("retry.maxRetries", 9)
				case "reset":
					a.resetPiSetting("defaultModel")
				default:
					a.setPiSetting("defaultModel", "chosen")
				}
			}
			screen.Post(change)
			screen.WaitUntil(5*time.Second, func() bool { return a.piSetErr != "" })
			restorePiRetryFile(t, path, `{"defaultModel":"original","quietStartup":true,"retry":{"maxRetries":7},"unknown":{"keep":"external"}}`)
			if kind == "button" {
				if !screen.Exists("id:pi-settings-retry") {
					t.Fatal("failed save has no retry action")
				}
				screen.Press("id:pi-settings-retry")
			} else {
				screen.Post(change)
			}
			screen.Settle()
			configWrites.Wait()
			screen.Settle()
			if a.piSetErr != "" {
				t.Fatalf("same-value retry did not clear failure: %s", a.piSetErr)
			}
			root := readPiRetryRoot(t, path)
			switch kind {
			case "number":
				if value, _ := piLookup(root, "retry.maxRetries"); value != float64(9) {
					t.Fatalf("retry count = %v, want 9", value)
				}
			case "reset":
				if _, ok := root["defaultModel"]; ok {
					t.Fatal("retry did not persist the reset")
				}
			default:
				if root["defaultModel"] != "chosen" {
					t.Fatalf("model = %v, want chosen", root["defaultModel"])
				}
			}
			if value, _ := piLookup(root, "unknown.keep"); value != "external" || root["quietStartup"] != true {
				t.Fatalf("retry overwrote external settings: %+v", root)
			}
		})
	}
}

func TestPiSettingsNextEditIncludesFailedChanges(t *testing.T) {
	screen, a, path := piRetryFixture(t)
	screen.Post(func() { a.setPiSetting("defaultModel", "chosen") })
	screen.WaitUntil(5*time.Second, func() bool { return a.piSetErr != "" })
	restorePiRetryFile(t, path, piRetryOriginal)
	screen.Post(func() { a.setPiSetting("retry.maxRetries", 9) })
	screen.Settle()
	configWrites.Wait()
	screen.Settle()
	root := readPiRetryRoot(t, path)
	if value, _ := piLookup(root, "retry.maxRetries"); root["defaultModel"] != "chosen" || value != float64(9) {
		t.Fatalf("next save lost a failed change: %+v", root)
	}
}

func TestPiSettingsQueuedFailuresRetryAllChanges(t *testing.T) {
	screen, a, path := piRetryFixture(t)
	screen.Post(func() {
		a.setPiSetting("defaultModel", "chosen")
		a.setPiSetting("retry.maxRetries", 9)
	})
	screen.WaitUntil(5*time.Second, func() bool { return a.piSetErr != "" })
	restorePiRetryFile(t, path, piRetryOriginal)
	screen.Post(func() { a.setPiSetting("retry.maxRetries", 9) })
	screen.Settle()
	configWrites.Wait()
	screen.Settle()
	root := readPiRetryRoot(t, path)
	if value, _ := piLookup(root, "retry.maxRetries"); root["defaultModel"] != "chosen" || value != float64(9) {
		t.Fatalf("retry lost queued failed changes: %+v", root)
	}
}
