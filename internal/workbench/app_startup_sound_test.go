//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestStartupUsesPreparedCustomSound(t *testing.T) {
	for _, kind := range []string{"valid", "missing", "empty", "too-large", "unconfigured"} {
		t.Run(kind, func(t *testing.T) {
			fakeProviders(t)
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_HOME", dir)
			st, err := newStore(dir)
			if err != nil {
				t.Fatal(err)
			}
			st.edit(func(c *config) {
				c.ScanPi = false
				c.AutoModelCatalog = false
				if kind != "unconfigured" {
					c.SoundCustom = "custom.wav"
				}
			})
			path := filepath.Join(dir, alertSoundDir, "custom.wav")
			data := []byte("RIFF prepared sound bytes")
			switch kind {
			case "empty":
				data = nil
			case "too-large":
				data = make([]byte, maxAlertSound+1)
			}
			if kind != "missing" && kind != "unconfigured" {
				if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, data, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			h, next := editorIOTestHost(t)
			var prepared *appStoreResult
			loadAppStore(h.cx, dir, func(result *appStoreResult) { prepared = result })
			publish := next()
			if kind == "valid" {
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
			}
			publish()
			if prepared == nil || prepared.err != nil {
				t.Fatal("startup preparation did not finish")
			}
			var a *app
			nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newAppWithStore(cx, prepared)
				return core.Text{Content: "prepared sound"}
			})
			t.Cleanup(func() {
				closeAllPi()
				configWrites.Wait()
				sessionDraftWrites.Wait()
				a.closeDiag()
			})
			if kind == "valid" {
				if !bytes.Equal(a.customSound, data) || a.customSoundFor != "custom.wav" || a.cfg.SoundCustom != "custom.wav" {
					t.Fatalf("startup reread or lost prepared sound: bytes=%d name=%q config=%q", len(a.customSound), a.customSoundFor, a.cfg.SoundCustom)
				}
			} else if len(a.customSound) != 0 || a.customSoundFor != "" || a.cfg.SoundCustom != "" || prepared.store.config().SoundCustom != "" {
				t.Fatal("bad or missing custom sound did not retain its empty fallback and config cleanup")
			}
		})
	}
}
