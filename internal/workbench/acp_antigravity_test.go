//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
)

func TestAntigravityACPPreset(t *testing.T) {
	preset := acpBuiltinPreset("antigravity")
	if preset == nil {
		t.Fatal("Google Antigravity ACP preset is missing")
	}
	if preset.Command != "agy" || !slices.Equal(preset.Args, []string{"acp"}) || preset.Npx || preset.Install != "" || !preset.Builtin {
		t.Fatalf("preset = %+v, want installed agy acp without npm", preset)
	}
	if preset.Homepage != "https://antigravity.google/docs/ide/extensions/acp/" || preset.BypassPermissions {
		t.Fatalf("preset documentation or default permissions = %+v", preset)
	}
	if args, ok := acpPresetInstallArgs(preset.ID); ok || len(args) != 0 {
		t.Fatalf("Antigravity must use its official installer, got npm args %v", args)
	}
	// Use a unique command so current Windows installation paths cannot pick
	// up the developer's real Antigravity installation.
	preset.Command = "pideck-test-agy"
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	if _, ready := acpPresetReady(*preset); ready {
		t.Fatal("an absent agy was detected as installed")
	}
	executable := preset.Command
	if runtime.GOOS == "windows" {
		executable += ".exe"
	}
	if err := os.WriteFile(filepath.Join(dir, executable), []byte("fixture"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, ready := acpPresetReady(*preset); !ready {
		t.Fatal("agy on the selected PATH was not detected")
	}
}

func TestAntigravityACPLaunchPermissions(t *testing.T) {
	preset := acpPreset{ID: "antigravity", Command: "agy", Args: make([]string, 1, 4)}
	preset.Args[0] = "acp"
	originalKey := acpWarmKey(preset, "project")
	if got := preset.launchArgs(); !slices.Equal(got, []string{"acp"}) {
		t.Fatalf("default launch args = %v", got)
	}
	preset.BypassPermissions = true
	want := []string{"acp", "--dangerously-skip-permissions"}
	if got := preset.launchArgs(); !slices.Equal(got, want) {
		t.Fatalf("bypass launch args = %v, want %v", got, want)
	}
	if !slices.Equal(preset.Args, []string{"acp"}) || preset.Args[:cap(preset.Args)][1] != "" {
		t.Fatalf("launch changed the stored arguments: %v", preset.Args[:cap(preset.Args)])
	}
	if acpWarmKey(preset, "project") == originalKey {
		t.Fatal("a normal-permission warm process can be reused for bypass")
	}
	state := acpModeState{CurrentModeID: "default"}
	if got, notice := (&app{}).applyACPAccess(nil, preset, "session", state); notice != "" || got.CurrentModeID != "default" {
		t.Fatalf("launch-only permissions tried a runtime mode: state=%+v notice=%q", got, notice)
	}
	preset.Args = append(preset.Args, "--dangerously-skip-permissions")
	if got := preset.launchArgs(); !slices.Equal(got, want) {
		t.Fatalf("explicit launch flag duplicated: %v", got)
	}
	preset.ID = "custom"
	preset.Args = []string{"acp"}
	if got := preset.launchArgs(); !slices.Equal(got, preset.Args) {
		t.Fatalf("an unrelated preset gained Antigravity flags: %v", got)
	}
}

// Antigravity publishes a thinking_level picker with thought_level category;
// tolerate the ID on older responses that omit the category as well.
func TestAntigravityACPThinkingOptions(t *testing.T) {
	for _, category := range []string{"thought_level", ""} {
		option := acpConfigOption{ID: "thinking_level", Name: "Thinking level", Category: category, Type: "select",
			CurrentValue: acpTextValue("high"), Values: json.RawMessage(`[
				{"value":"low","name":"Low"},{"value":"medium","name":"Medium"},
				{"value":"high","name":"High"},{"value":"extra","name":"Extra"},{"value":"max","name":"Max"}]`)}
		if option.kind() != acpOptionThinking || len(option.Choices()) != 5 || !option.hasValue(acpTextValue("max")) {
			t.Fatalf("thinking option with category %q is not usable: %+v", category, option)
		}
		if option.hasValue(acpTextValue("invented")) {
			t.Fatal("an unsupported thinking level was accepted")
		}
	}
}
