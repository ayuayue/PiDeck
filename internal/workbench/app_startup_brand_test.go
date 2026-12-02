//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"encoding/base64"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestStartupUsesPreparedBrand(t *testing.T) {
	for _, kind := range []string{"svg", "raster", "invalid", "empty"} {
		t.Run(kind, func(t *testing.T) {
			fakeProviders(t)
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_HOME", dir)
			st, err := newStore(dir)
			if err != nil {
				t.Fatal(err)
			}
			value := ""
			switch kind {
			case "svg":
				value = "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(`<svg viewBox="0 0 40 20"><rect width="40" height="20" fill="#E48A7A"/></svg>`))
			case "raster":
				value = "data:image/png;base64," + base64.StdEncoding.EncodeToString(queueTestPNG(t))
			case "invalid":
				value = "data:image/png;base64,invalid"
			}
			st.edit(func(c *config) {
				c.ScanPi = false
				c.AutoModelCatalog = false
				c.LogoStyle = logoStyleCustom
				c.LogoCustomImage = value
				c.AppDisplayName = "Prepared brand"
			})
			h, next := editorIOTestHost(t)
			var prepared *appStoreResult
			loadAppStore(h.cx, dir, func(result *appStoreResult) { prepared = result })
			next()()
			if prepared == nil || prepared.err != nil {
				t.Fatal("startup preparation did not finish")
			}
			if kind == "svg" && prepared.brand.svg == nil || kind == "raster" && len(prepared.brand.data) == 0 {
				t.Fatal("startup worker did not prepare the configured brand image")
			}
			if (kind == "invalid" || kind == "empty") && (prepared.brand.svg != nil || len(prepared.brand.data) != 0) {
				t.Fatal("invalid or empty branding did not retain the default image")
			}
			var a *app
			nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newAppWithStore(cx, prepared)
				return core.Text{Content: "prepared brand"}
			})
			t.Cleanup(func() {
				closeAllPi()
				configWrites.Wait()
				sessionDraftWrites.Wait()
				a.closeDiag()
			})
			if a.customBrand.svg != prepared.brand.svg || !bytes.Equal(a.customBrand.data, prepared.brand.data) {
				t.Fatal("startup decoded the logo again instead of publishing the prepared image")
			}
			if a.cfg.AppDisplayName != "Prepared brand" || a.brandBusy.GetUntracked() || a.brandError.GetUntracked() != "" || a.brandImageSeq != 1 {
				t.Fatal("publishing the prepared image changed brand name or pending-operation state")
			}
		})
	}
}
