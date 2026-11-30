//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestPiSettingsKeepsRuntimeDefaults(t *testing.T) {
	for _, body := range []string{"", `{}`, `{"retry":{"maxRetries":7},"compaction":{"reserveTokens":4096}}`} {
		t.Run(body, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_PI_CONFIG", dir)
			if body != "" {
				if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(body), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			s, err := readPiSettings()
			if err != nil || !s.RetryEnabled || !s.CompactionEnabled {
				t.Fatalf("missing switches must follow pi's enabled defaults: %+v, %v", s, err)
			}
		})
	}
}

func TestPiSettingsMaterializesDefaultsWithoutClobberingUserValues(t *testing.T) {
	for _, body := range []string{
		`{}`,
		`{"retry":{"provider":{"maxRetries":2}},"compaction":{"reserveTokens":0},"unknown":{"keep":true}}`,
		`{"retry":{"enabled":false,"maxRetries":0},"compaction":{"enabled":false},"defaultThinkingLevel":"high"}`,
	} {
		t.Run(body, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_PI_CONFIG", dir)
			path := filepath.Join(dir, "settings.json")
			if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
				t.Fatal(err)
			}
			before, err := readPiSettings()
			if err != nil {
				t.Fatal(err)
			}
			settings := clonePiSettings(before)
			settings.Values["quietStartup"] = true
			settings.Present["quietStartup"] = true
			if err := savePiSettings(before, settings); err != nil {
				t.Fatal(err)
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var got map[string]any
			if err := json.Unmarshal(raw, &got); err != nil {
				t.Fatal(err)
			}
			if got["quietStartup"] != true || got["hideThinkingBlock"] != false || got["theme"] != "system" {
				t.Fatalf("edit did not preserve the selected value and materialize fixed defaults: %s", raw)
			}
			if got["defaultTools"] == nil || got["enableInstallTelemetry"] != true {
				t.Fatalf("default list or default-true setting was not materialized: %s", raw)
			}
			original := mustObject(t, body)
			if original["unknown"] != nil && got["unknown"] == nil {
				t.Fatalf("unknown setting was dropped: %s", raw)
			}
			retry, _ := got["retry"].(map[string]any)
			compaction, _ := got["compaction"].(map[string]any)
			if want, ok := original["retry"].(map[string]any); ok {
				for key, value := range want {
					if nested, ok := value.(map[string]any); ok {
						gotNested, _ := retry[key].(map[string]any)
						for nestedKey, nestedValue := range nested {
							if !piValueEqual(gotNested[nestedKey], nestedValue) {
								t.Fatalf("retry.%s.%s changed from %v to %v", key, nestedKey, nestedValue, gotNested[nestedKey])
							}
						}
						continue
					}
					if !piValueEqual(retry[key], value) {
						t.Fatalf("retry.%s changed from %v to %v", key, value, retry[key])
					}
				}
			}
			if want, ok := original["compaction"].(map[string]any); ok {
				for key, value := range want {
					if !piValueEqual(compaction[key], value) {
						t.Fatalf("compaction.%s changed from %v to %v", key, value, compaction[key])
					}
				}
			}
			if thinking := original["defaultThinkingLevel"]; thinking != nil && got["defaultThinkingLevel"] != thinking {
				t.Fatalf("default thinking level changed: got %v want %v", got["defaultThinkingLevel"], thinking)
			}
		})
	}
}

func mustObject(t *testing.T, body string) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestPiSettingsPreservesLaterFileEdits(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	path := filepath.Join(dir, "settings.json")
	if err := os.WriteFile(path, []byte(`{"retry":{"maxRetries":7}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	before, err := readPiSettings()
	if err != nil {
		t.Fatal(err)
	}
	later := []byte(`{"retry":{"enabled":false,"maxRetries":9},"custom":"keep"}`)
	if err := os.WriteFile(path, later, 0o600); err != nil {
		t.Fatal(err)
	}
	s := before
	s.QuietStartup = true
	if err := savePiSettings(before, s); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	retry, _ := got["retry"].(map[string]any)
	if got["quietStartup"] != true || got["custom"] != "keep" || retry["enabled"] != false || retry["maxRetries"] != float64(9) {
		t.Fatalf("saving an unrelated switch replaced a later file edit: %s", raw)
	}
	if got["theme"] != "system" || got["defaultTools"] == nil {
		t.Fatalf("save did not materialize fixed defaults: %s", raw)
	}
}
