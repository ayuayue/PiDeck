//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestStartupSecurityPolicyPreparedBeforeUI(t *testing.T) {
	for _, level := range []string{"off", "standard", "strict", "unknown", "write-failure"} {
		t.Run(level, func(t *testing.T) {
			fakeProviders(t)
			dir := t.TempDir()
			st, err := newStore(dir)
			if err != nil {
				t.Fatal(err)
			}
			st.edit(func(c *config) {
				c.ScanPi = false
				c.AutoModelCatalog = false
				c.SecurityLevel = level
			})
			path := filepath.Join(dir, securityPolicyFile)
			if level == "write-failure" {
				if err := os.Mkdir(path, 0o755); err != nil {
					t.Fatal(err)
				}
			}
			before := securityPolicyPath
			h, next := editorIOTestHost(t)
			var prepared *appStoreResult
			loadAppStore(h.cx, dir, func(result *appStoreResult) { prepared = result })
			publish := next()
			if prepared != nil || securityPolicyPath != before {
				t.Fatal("worker changed the published security policy before the UI accepted it")
			}
			if level != "write-failure" {
				raw, err := os.ReadFile(path)
				if err != nil {
					t.Fatalf("startup worker did not prepare the security policy: %v", err)
				}
				var got securityPolicy
				if err := json.Unmarshal(raw, &got); err != nil {
					t.Fatal(err)
				}
				want := level
				if level == "unknown" {
					want = "off"
				}
				if got.SchemaVersion != 1 || !got.Enabled || got.DefaultLevelID != want || len(got.Levels) != 3 {
					t.Fatalf("prepared policy changed its contract: %+v", got)
				}
			}
			publish()
			if prepared == nil || prepared.err != nil {
				t.Fatalf("policy write blocked application startup: %+v", prepared)
			}
			if level == "write-failure" {
				if prepared.policyPath != "" {
					t.Fatalf("failed policy write published a usable path: %q", prepared.policyPath)
				}
			} else if prepared.policyPath != path {
				t.Fatalf("startup policy path = %q, want %q", prepared.policyPath, path)
			}
		})
	}
}
