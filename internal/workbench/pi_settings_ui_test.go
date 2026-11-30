//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestPiSettingsNumbersKeepInvalidInputLocal(t *testing.T) {
	for _, mode := range []string{"light", "dark"} {
		t.Run(mode, func(t *testing.T) { testPiSettingsNumberInput(t, mode == "dark") })
	}
}

func testPiSettingsNumberInput(t *testing.T, dark bool) {
	prefix := "settings-pi-light-"
	if dark {
		prefix = "settings-pi-dark-"
	}
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	t.Cleanup(configWrites.Wait)
	path := filepath.Join(dir, "settings.json")
	initial := []byte(`{"retry":{"maxRetries":7},"compaction":{"reserveTokens":4096,"keepRecentTokens":2048}}`)
	if err := os.WriteFile(path, initial, 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := readPiSettings()
	if err != nil {
		t.Fatal(err)
	}
	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		cx.SetAppearance(core.AppearanceLight)
		if dark {
			cx.SetAppearance(core.AppearanceDark)
		}
		built = &app{cx: cx, piSet: s, piSetRev: core.NewSignal(cx, 0)}
		return core.View{Style: ui.FillRest.Merge(core.Style{FontFamily: cx.Theme().Sans, Padding: core.All(16)}),
			StyleFunc: func() core.Style { return core.Style{Background: ui.ColorsOf(cx).Background()} },
			Children:  []core.Node{core.View{Style: core.Style{Width: core.Pt(420), Height: core.Pct(100)}, Children: []core.Node{built.settingsPi()}}}}
	}, nsgotest.Size(960, 640), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))
	screen.WaitFor("id:settings-page", 5*time.Second)
	piExpandGroups(t, screen)
	if piSettingValueText(piSettingSpec{Kind: piSettingNumber}, built.piSet.Values["retry.maxRetries"]) != "7" ||
		piSettingValueText(piSettingSpec{Kind: piSettingNumber}, built.piSet.Values["compaction.reserveTokens"]) != "4096" ||
		piSettingValueText(piSettingSpec{Kind: piSettingNumber}, built.piSet.Values["compaction.keepRecentTokens"]) != "2048" {
		t.Fatal("opening pi settings did not populate the saved number fields")
	}
	if nsgotest.Target() != "" {
		screen.Screenshot(prefix + "overview")
	}
	reveal := func(id string) {
		t.Helper()
		fields := screen.QueryMounted("id:" + id)
		if len(fields) != 1 {
			t.Fatalf("field %s not mounted", id)
		}
		field, viewport := fields[0].Bounds(), screen.Find("id:settings-page").Bounds()
		if field.Origin.Y < viewport.Origin.Y || field.Origin.Y+field.Size.Height > viewport.Origin.Y+viewport.Size.Height {
			screen.Scroll("id:settings-page", field.Origin.Y-viewport.Origin.Y-80)
		}
		screen.Focus("id:" + id)
	}
	for _, tc := range []struct{ id, value string }{{"pi-retry-max", "invalid"}, {"pi-reserve-tokens", "-1"}, {"pi-keep-tokens", "3.5"}} {
		reveal(tc.id)
		screen.Clear("id:" + tc.id)
		screen.Type("id:"+tc.id, tc.value)
		screen.Submit("id:" + tc.id)
		configWrites.Wait()
		if built.piSet.RetryMax != 7 || built.piSet.ReserveTokens != 4096 || built.piSet.KeepRecentTokens != 2048 {
			t.Fatalf("invalid input %q changed settings: %+v", tc.value, built.piSet)
		}
		raw, err := os.ReadFile(path)
		if err != nil || string(raw) != string(initial) {
			t.Fatalf("invalid input %q changed the file: %s, %v", tc.value, raw, err)
		}
		// NumberInput rejects invalid text by restoring the last committed value;
		// the setting-specific error view is used by text/JSON editors.
		page := screen.Find("id:settings-page")
		if page.Content.Width > page.Bounds().Size.Width+1 {
			t.Fatalf("pi number input overflows the settings column: content=%v viewport=%v", page.Content, page.Bounds())
		}
		if nsgotest.Target() != "" {
			screen.Screenshot(prefix + "invalid-" + tc.id)
		}
	}
	reveal("pi-retry-max")
	screen.Clear("id:pi-retry-max")
	screen.Type("id:pi-retry-max", "9")
	// Leaving a valid number field saves it without requiring Return.
	reveal("pi-reserve-tokens")
	configWrites.Wait()
	if built.piSet.RetryMax != 9 {
		t.Fatalf("leaving the retry field did not apply the valid value: settings=%+v", built.piSet)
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
	compaction, _ := got["compaction"].(map[string]any)
	if retry["maxRetries"] != float64(9) || compaction["reserveTokens"] != float64(4096) || compaction["keepRecentTokens"] != float64(2048) || got["defaultTools"] == nil {
		t.Fatalf("valid numeric input or materialized defaults missing: %s", raw)
	}
}

func TestPiDefaultToolsOffersChoicesAndKeepsCustomRules(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	t.Cleanup(configWrites.Wait)
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(`{"defaultTools":["read","bash","+codemode","-grep"]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	settings, err := readPiSettings()
	if err != nil {
		t.Fatal(err)
	}
	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		built = &app{cx: cx, piSet: settings, piSetRev: core.NewSignal(cx, 0)}
		return core.View{Style: ui.FillRest.Merge(core.Style{FontFamily: cx.Theme().Sans, Padding: core.All(16)}),
			Children: []core.Node{core.View{Style: core.Style{Width: core.Pt(420), Height: core.Pct(100)}, Children: []core.Node{built.settingsPi()}}}}
	}, nsgotest.Size(960, 640), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))
	piExpandGroups(t, screen)
	// Keep the target group in the viewport instead of depending on a fixed
	// scroll offset while all settings groups are expanded.
	screen.Press("text:模型与推理")
	screen.Press("text:交互与队列")
	screen.WaitFor("id:pi-setting-defaultTools", 5*time.Second)

	if len(screen.Query(`id:pi-setting-defaultTools >> text:"read"`)) != 0 {
		t.Fatal("the closed multi-select repeats a selected tool as field text")
	}
	if len(screen.Query(`id:pi-setting-defaultTools-custom >> text:"+codemode"`)) != 1 || len(screen.Query(`id:pi-setting-defaultTools-custom >> text:"-grep"`)) != 1 {
		t.Fatal("custom tool rules are not shown in their separate editor")
	}
	screen.Press("id:pi-setting-defaultTools >> role:button")
	screen.WaitFor("role:option read", 5*time.Second)
	screen.Find("role:option bash")
	screen.Find("role:option powershell")
	if !screen.Find("role:option read").Props.Selected || !screen.Find("role:option bash").Props.Selected {
		t.Fatal("saved built-in tools are not marked selected in the options")
	}

	screen.Press("role:option write")
	configWrites.Wait()
	got := piStringSlice(built.piSet.Values["defaultTools"])
	want := []string{"read", "bash", "+codemode", "-grep", "write"}
	if !piValueEqual(got, want) {
		t.Fatalf("selecting a built-in tool changed the saved order or custom rules: got %v want %v", got, want)
	}
	if nsgotest.Target() != "" {
		screen.Screenshot("settings-pi-default-tools-multiselect")
	}
}

func TestPiSettingsSavesQueuedEditsInOrder(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	t.Cleanup(configWrites.Wait)
	gate := make(chan struct{})
	var release sync.Once
	theSettings, err := readPiSettings()
	if err != nil {
		t.Fatal(err)
	}
	theSettings.saveDone = gate
	t.Cleanup(func() { release.Do(func() { close(gate) }) })
	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = &app{cx: cx, piSet: theSettings, piSetRev: core.NewSignal(cx, 0)}
		return core.View{}
	}, nsgotest.Size(960, 640))
	screen.Post(func() {
		built.updatePiSettings(func(s *piSettings) { s.QuietStartup = true })
		built.updatePiSettings(func(s *piSettings) { s.RetryEnabled = false })
		built.updatePiSettings(func(s *piSettings) { s.RetryEnabled = true })
		built.updatePiSettings(func(s *piSettings) { s.ReserveTokens = 4096 })
		built.updatePiSettings(func(s *piSettings) { s.KeepRecentTokens = 2048 })
		built.updatePiSettings(func(s *piSettings) { s.ReserveTokens = 0 })
	})
	screen.WaitUntil(5*time.Second, func() bool {
		return built.piSet.QuietStartup && built.piSet.RetryEnabled && built.piSet.ReserveTokens == 0 && built.piSet.KeepRecentTokens == 2048
	})
	path := filepath.Join(dir, "settings.json")
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("save bypassed its predecessor: %v", err)
	}
	release.Do(func() { close(gate) })
	configWrites.Wait()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	retry, _ := got["retry"].(map[string]any)
	compaction, _ := got["compaction"].(map[string]any)
	if got["quietStartup"] != true || retry["enabled"] != true || retry["maxRetries"] != float64(3) || compaction["reserveTokens"] != float64(0) || compaction["keepRecentTokens"] != float64(2048) || got["defaultTools"] == nil {
		t.Fatalf("queued saves lost, reordered edits, or defaults: %s", raw)
	}
}

func TestPiCompactionSliderConversion(t *testing.T) {
	if got := piCompactionSliderPercent(16384, 200000); got != 8.192 {
		t.Fatalf("reserve token percentage = %v, want 8.192", got)
	}
	if got := piCompactionSliderPercent(120000, 200000); got != piCompactionSliderMaxPercent {
		t.Fatalf("slider should cap at %v%%, got %v%%", piCompactionSliderMaxPercent, got)
	}
	if got := piCompactionTokensFromPercent(8, 200000); got != 16000 {
		t.Fatalf("8%% of 200k = %v tokens, want 16000", got)
	}
	if got := piCompactionTokensFromPercent(12.5, 100000); got != 12500 {
		t.Fatalf("12.5%% of 100k = %v tokens, want 12500", got)
	}
	if got := piCompactionTokensFromPercent(10, 0); got != 0 {
		t.Fatalf("invalid window converted to %v tokens, want 0", got)
	}
}

func TestPiCompactionSliderUsesModelWindowAndSavesAbsoluteTokens(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	t.Cleanup(configWrites.Wait)
	path := filepath.Join(dir, "settings.json")
	initial := []byte(`{"defaultProvider":"fixture","defaultModel":"fixture-chat","compaction":{"reserveTokens":10000,"keepRecentTokens":5000}}`)
	if err := os.WriteFile(path, initial, 0o600); err != nil {
		t.Fatal(err)
	}
	settings, err := readPiSettings()
	if err != nil {
		t.Fatal(err)
	}
	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		built = &app{cx: cx, piSet: settings, piSetRev: core.NewSignal(cx, 0),
			providers: core.NewSignalFunc(cx, []providerInfo{{ID: "fixture", Models: []modelConfig{{ID: "fixture-chat", ContextWindow: 100000}}}}, nil)}
		return core.View{Style: ui.FillRest.Merge(core.Style{FontFamily: cx.Theme().Sans, Padding: core.All(16)}),
			Children: []core.Node{core.View{Style: core.Style{Width: core.Pt(420), Height: core.Pct(100)}, Children: []core.Node{built.settingsPi()}}}}
	}, nsgotest.Size(960, 640), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))

	piExpandGroups(t, screen)
	screen.ScrollIntoView("id:pi-reserve-tokens-percent")
	slider := screen.Find("id:pi-reserve-tokens-percent")
	if got := screen.Find("id:pi-reserve-tokens-percent-thumb").Props.Value.Now; got != 10 {
		t.Fatalf("slider value = %v%%, want 10%% for 10,000 / 100,000", got)
	}
	screen.Find("id:pi-reserve-tokens")
	if got := screen.Find("id:pi-reserve-tokens-reference-model").Text; !strings.Contains(got, "fixture/fixture-chat") {
		t.Fatalf("reserve slider has the wrong reference model: %q", got)
	}
	finger := screen.Touch("id:pi-reserve-tokens-percent", core.Point{X: slider.Bounds().Size.Width / 10, Y: slider.Bounds().Size.Height / 2})
	finger.Move(core.Point{X: slider.Bounds().Size.Width * 3 / 4, Y: slider.Bounds().Size.Height / 2})
	finger.Lift()
	percent := float64(screen.Find("id:pi-reserve-tokens-percent-thumb").Props.Value.Now)
	if percent <= 10 {
		t.Fatalf("drag did not update the slider draft: %v%%", percent)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(before) != string(initial) || built.piSet.ReserveTokens != 10000 {
		t.Fatalf("drag wrote settings before the user saved: file=%s, settings=%+v", before, built.piSet)
	}
	screen.Press("id:pi-reserve-tokens-percent-save")
	configWrites.Wait()
	want := piCompactionTokensFromPercent(percent, 100000)
	if got := float64(built.piSet.ReserveTokens); got != want {
		t.Fatalf("saved reserve tokens = %v, want %v from %v%%", got, want, percent)
	}
	var saved map[string]any
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	compaction, _ := saved["compaction"].(map[string]any)
	if compaction["reserveTokens"] != want {
		t.Fatalf("settings.json reserveTokens = %v, want absolute token count %v", compaction["reserveTokens"], want)
	}
}

func TestPiSettingMapEditorsAddAndRemoveEntries(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	t.Cleanup(configWrites.Wait)
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	settings, err := readPiSettings()
	if err != nil {
		t.Fatal(err)
	}
	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		built = &app{cx: cx, piSet: settings, piSetRev: core.NewSignal(cx, 0)}
		return core.View{Style: ui.FillRest.Merge(core.Style{FontFamily: cx.Theme().Sans, Padding: core.All(16)}),
			Children: []core.Node{core.View{Style: core.Style{Width: core.Pt(420), Height: core.Pct(100)}, Children: []core.Node{built.settingsPi()}}}}
	}, nsgotest.Size(960, 640), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))
	screen.WaitFor("id:pi-settings-groups", 5*time.Second)
	piExpandGroups(t, screen)

	// The thinking-level table is edited as a row per model reference instead
	// of a raw JSON object.
	screen.WaitFor("id:pi-setting-modelThinkingLevels-empty", 5*time.Second)
	screen.Type("id:pi-setting-modelThinkingLevels-new-key", "magpie/juzi")
	screen.Press("id:pi-setting-modelThinkingLevels-add")
	configWrites.Wait()
	table, _ := built.piSet.Values["modelThinkingLevels"].(map[string]any)
	if table["magpie/juzi"] != "medium" {
		t.Fatalf("added thinking level entry = %v, want medium", built.piSet.Values["modelThinkingLevels"])
	}
	screen.WaitFor("id:pi-setting-modelThinkingLevels-remove-magpie-juzi", 5*time.Second)
	screen.Press("id:pi-setting-modelThinkingLevels-remove-magpie-juzi")
	configWrites.Wait()
	if table, _ := built.piSet.Values["modelThinkingLevels"].(map[string]any); len(table) != 0 {
		t.Fatalf("removed entry is still stored: %v", table)
	}
}
