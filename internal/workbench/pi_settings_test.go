//go:build !js && !android && !ios

package workbench

// Checks pi's settings round-trip and the controls in the models page.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

// piExpandGroups opens every group so its rows are mounted for interaction.
// A group whose first row is already mounted is open.
func piExpandGroups(t *testing.T, screen *nsgotest.App) {
	t.Helper()
	first := map[string]string{}
	var groups []string
	for _, spec := range piSettingSpecs() {
		if _, ok := first[spec.Group]; !ok {
			groups = append(groups, spec.Group)
		}
		first[spec.Group] = spec.Path
	}
	for _, group := range groups {
		if len(screen.QueryMounted("id:"+piSettingID(first[group]))) > 0 {
			continue
		}
		screen.Press("text:" + apptext.T(group))
	}
}

func TestPiSettingsRoundTrip(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	path := filepath.Join(dir, "settings.json")
	body := `{"unknown":{"x":1},"retry":{"enabled":true,"maxRetries":3,"provider":{"maxRetries":2}},
		"compaction":{"enabled":false,"reserveTokens":1000}}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := readPiSettings()
	if err != nil || !s.Loaded || !s.RetryEnabled || s.RetryMax != 3 || s.CompactionEnabled || s.ReserveTokens != 1000 {
		t.Fatalf("read = %+v, %v", s, err)
	}
	before := s
	s.HideThinking = true
	s.QuietStartup = true
	s.DefaultThinking = "high"
	s.RetryMax = 9
	s.CompactionEnabled = true
	s.KeepRecentTokens = 500
	if err := savePiSettings(before, s); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var root map[string]any
	if json.Unmarshal(raw, &root) != nil {
		t.Fatalf("file = %s", raw)
	}
	if root["unknown"] == nil || root["hideThinkingBlock"] != true || root["defaultThinkingLevel"] != "high" {
		t.Fatalf("root = %v", root)
	}
	retry, _ := root["retry"].(map[string]any)
	if retry["maxRetries"] != float64(9) || retry["provider"] == nil {
		t.Fatalf("retry = %v", retry)
	}
	compaction, _ := root["compaction"].(map[string]any)
	if compaction["enabled"] != true || compaction["keepRecentTokens"] != float64(500) {
		t.Fatalf("compaction = %v", compaction)
	}
}

func TestPiSettingsDefaultsAndCatalogCoverage(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	settings, err := readPiSettings()
	if err != nil {
		t.Fatal(err)
	}
	if settings.Loaded || len(settings.Values) != len(piSettingSpecs()) {
		t.Fatalf("missing file should show one default for every editable setting: loaded=%v values=%d specs=%d", settings.Loaded, len(settings.Values), len(piSettingSpecs()))
	}
	seen := map[string]bool{}
	for _, spec := range piSettingSpecs() {
		if seen[spec.Path] {
			t.Errorf("duplicate pi setting path %q", spec.Path)
		}
		seen[spec.Path] = true
		if _, ok := settings.Values[spec.Path]; !ok {
			t.Errorf("%s has no displayed default", spec.Path)
		}
		if settings.Present[spec.Path] {
			t.Errorf("missing file reports %s as user-configured", spec.Path)
		}
		for language, catalog := range apptext.Catalogs {
			for _, text := range []string{spec.Group, spec.Label} {
				if catalog[text] == "" {
					t.Errorf("%s is missing %s translation for %q", language, text, text)
				}
			}
			if text := piSettingDefaultText(spec); hasHan(text) && catalog[text] == "" {
				t.Errorf("%s is missing pi setting default translation for %q", language, text)
			}
			for _, option := range spec.Choices {
				if hasHan(option.Label) && catalog[option.Label] == "" {
					t.Errorf("%s is missing pi setting choice translation for %q", language, option.Label)
				}
			}
		}
	}
	if len(seen) < 70 {
		t.Fatalf("pi settings catalog looks incomplete: only %d entries", len(seen))
	}
	for _, text := range []string{
		"这里管理 pi 的 settings.json。没有写入的项会显示 pi 当前版本的默认值；第一次保存时会补齐有固定默认值的基础项。",
		"当前还没有 settings.json；修改任意设置后会自动创建，并保留其他未知字段。",
		"修改后由之后启动的 pi 进程使用。", "默认值：%s", "当前使用默认值", "重新读取",
		"请输入数字", "请输入有效数字", "请输入有效的 JSON", "JSON 格式错误", "该设置不支持直接编辑",
		"数值超出允许范围", "请输入对象或数组", "请输入 JSON 对象", "请输入 JSON 数组",
	} {
		for language, catalog := range apptext.Catalogs {
			if catalog[text] == "" {
				t.Errorf("%s is missing pi settings UI translation for %q", language, text)
			}
		}
	}
}

func TestPiSettingsMaterializesFixedDefaultsAndPreservesUnknownValues(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	path := filepath.Join(dir, "settings.json")
	before, err := readPiSettings()
	if err != nil {
		t.Fatal(err)
	}
	settings := clonePiSettings(before)
	settings.Values["hideThinkingBlock"] = true
	settings.Present["hideThinkingBlock"] = true
	if err := os.WriteFile(path, []byte(`{"defaultThinkingLevel":"high","retry":{"maxRetries":8},"custom":{"keep":true}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := savePiSettings(before, settings); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var root map[string]any
	if err := json.Unmarshal(raw, &root); err != nil {
		t.Fatal(err)
	}
	if root["hideThinkingBlock"] != true || root["defaultThinkingLevel"] != "high" || root["theme"] != "system" || root["custom"] == nil {
		t.Fatalf("save lost the edit, user values, or unknown fields: %s", raw)
	}
	retry, _ := root["retry"].(map[string]any)
	if retry["maxRetries"] != float64(8) || retry["enabled"] != true {
		t.Fatalf("save clobbered a user retry value or failed to fill its default: %s", raw)
	}
	for _, path := range []string{"defaultModel", "defaultProvider", "sessionDir", "httpProxy", "retry.provider.timeoutMs", "enabledModels"} {
		if _, exists := piLookup(root, path); exists {
			t.Errorf("dynamic or inherited default %s should remain unset", path)
		}
	}
	for _, spec := range piSettingSpecs() {
		if !spec.Materialize {
			continue
		}
		if _, exists := piLookup(root, spec.Path); !exists {
			t.Errorf("fixed default %s was not saved", spec.Path)
		}
	}
}

func TestPiSettingValidationMatchesControlTypes(t *testing.T) {
	for _, tc := range []struct {
		path  string
		value any
		valid bool
	}{
		{"compaction.reserveTokens", -1, false},
		{"compaction.keepRecentTokens", 3.5, false},
		{"retry.maxRetries", 1.5, false},
		{"codemode.inlineBudget", 0, true},
		{"editorPaddingX", 4, false},
		{"autocompleteMaxVisible", 3, true},
		{"fullscreenWheelScrollLines", 101, false},
		{"httpIdleTimeoutMs", "disabled", true},
		{"modelThinkingLevels", "not an object", false},
		{"skills", map[string]any{"customDirectories": []any{"skills"}}, true},
	} {
		spec, ok := piSettingSpecByPath(tc.path)
		if !ok {
			t.Fatalf("missing spec %s", tc.path)
		}
		err := piValidateSetting(spec, tc.value)
		if (err == nil) != tc.valid {
			t.Errorf("validate %s=%v: err=%v, want valid=%v", tc.path, tc.value, err, tc.valid)
		}
	}
	if value, err := piParseSetting(piSettingSpec{Kind: piSettingLines}, "read\nbash\nwrite"); err != nil || !piValueEqual(value, []string{"read", "bash", "write"}) {
		t.Errorf("line-list parser = %#v, %v", value, err)
	}
}

func hasHan(text string) bool {
	for _, r := range text {
		if r >= 0x3400 && r <= 0x9fff {
			return true
		}
	}
	return false
}

func TestPiSettingsControls(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	home := t.TempDir()
	cfgDir := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", cfgDir)
	path := filepath.Join(cfgDir, "settings.json")
	if err := os.WriteFile(path, []byte(`{"quietStartup":false}`), 0o600); err != nil {
		t.Fatal(err)
	}
	app := nsgotest.Start(t, Root, nsgotest.Size(1200, 800))
	app.Press("label:设置")
	app.Press("id:settings-tab-pi")
	app.WaitFor("id:pi-settings-groups", 5*time.Second)
	piExpandGroups(t, app)
	app.WaitFor("id:pi-hide-thinking", 5*time.Second)
	app.WaitFor("id:pi-setting-defaultTools", 5*time.Second)
	app.WaitFor("id:pi-setting-terminal-showImages", 5*time.Second)
	app.Press("id:pi-hide-thinking")
	app.WaitUntil(5*time.Second, func() bool {
		raw, err := os.ReadFile(path)
		return err == nil && strings.Contains(string(raw), `"hideThinkingBlock": true`) && strings.Contains(string(raw), `"defaultTools"`)
	})
	app.Clear("id:pi-retry-max")
	app.Type("id:pi-retry-max", "7")
	app.Submit("id:pi-retry-max")
	app.WaitUntil(5*time.Second, func() bool {
		raw, err := os.ReadFile(path)
		return err == nil && strings.Contains(string(raw), `"maxRetries": 7`)
	})
}
