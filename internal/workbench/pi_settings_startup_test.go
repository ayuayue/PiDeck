//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestStartupPiSettingsLoad(t *testing.T) {
	for _, kind := range []string{"valid", "missing", "invalid-json"} {
		t.Run(kind, func(t *testing.T) {
			home, piDir := t.TempDir(), t.TempDir()
			t.Setenv("PIDECK_V2_HOME", home)
			t.Setenv("PIDECK_V2_PI_CONFIG", piDir)
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			raw, err := json.Marshal(config{Version: configVersion, Theme: "light", ScanPi: false, AutoModelCatalog: false})
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
				t.Fatal(err)
			}
			switch kind {
			case "valid":
				writePiSettingsLoadFile(t, piDir, `{"defaultProvider":"disk-provider","retry":{"enabled":false,"maxRetries":9}}`)
			case "invalid-json":
				writePiSettingsLoadFile(t, piDir, "{")
			}
			defaults := piSettingsFromRoot(nil, false)
			var a *app
			var started, initialDefaults bool
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newApp(cx)
				started = a.piSetLoad != nil
				initialDefaults = !a.piSet.Loaded && piSettingsValuesEqual(defaults, a.piSet)
				return core.Text{TestID: "startup-pi-settings", ContentFunc: func() string {
					a.piSetRev.Get()
					if a.piSetLoad != nil {
						return "pending"
					}
					if a.piSetErr != "" {
						return "failed"
					}
					return fmt.Sprintf("%t:%v:%t:%d", a.piSet.Loaded, a.piSet.Values["defaultProvider"], a.piSet.RetryEnabled, a.piSet.RetryMax)
				}}
			}, nsgotest.Size(640, 360))
			t.Cleanup(sessionDraftWrites.Wait)
			t.Cleanup(configWrites.Wait)
			t.Cleanup(a.closeDiag)
			t.Cleanup(closeAllPi)
			if !started || !initialDefaults {
				t.Fatalf("startup read settings synchronously: pending=%t initialDefaults=%t", started, initialDefaults)
			}
			want := fmt.Sprintf("false:%v:%t:%d", defaults.Values["defaultProvider"], defaults.RetryEnabled, defaults.RetryMax)
			switch kind {
			case "valid":
				want = "true:disk-provider:false:9"
			case "invalid-json":
				want = "failed"
			}
			screen.WaitFor(fmt.Sprintf("text:%q", want), 5*time.Second)
			onNativeUI(t, screen, a, func() {
				if a.piSetLoad != nil {
					t.Fatal("startup settings load remained pending after publication")
				}
				if kind != "valid" && (a.piSet.Loaded || !piSettingsValuesEqual(defaults, a.piSet)) {
					t.Fatal("missing or invalid startup settings lost their effective defaults")
				}
			})
		})
	}
}
