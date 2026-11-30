//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestPiNumberFeedbackRejectsAndRecovers(t *testing.T) {
	for _, tc := range []struct{ path, invalid string }{
		{"retry.maxRetries", "1.5"}, {"retry.maxRetries", "-1"},
		{"retry.maxRetries", "NaN"}, {"retry.maxRetries", "invalid"},
		{"retry.maxRetries", "9007199254740992"}, {"editorPaddingX", "4"},
		{"compaction.reserveTokens", "-1"}, {"compaction.keepRecentTokens", "3.5"},
	} {
		t.Run(tc.path+"/"+tc.invalid, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_PI_CONFIG", dir)
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			t.Cleanup(configWrites.Wait)
			path := filepath.Join(dir, "settings.json")
			raw := []byte(`{"retry":{"maxRetries":7},"editorPaddingX":1,"compaction":{"reserveTokens":4096,"keepRecentTokens":2048}}`)
			if err := os.WriteFile(path, raw, 0o600); err != nil {
				t.Fatal(err)
			}
			settings, err := readPiSettings()
			if err != nil {
				t.Fatal(err)
			}
			spec, _ := piSettingSpecByPath(tc.path)
			id := piSettingID(tc.path)
			var a *app
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				cx.SetTheme(viewkit.Theme())
				a = &app{cx: cx, piSet: settings, piSetRev: core.NewSignal(cx, 0)}
				return core.View{Style: core.Style{Gap: 8}, Children: []core.Node{a.piSettingControl(cx, spec), core.Input{TestID: "blur-target", Label: "Focus target"}}}
			}, nsgotest.Size(360, 500))
			inputID := screen.Find("id:" + id).ID
			screen.Clear("id:" + id)
			screen.Type("id:"+id, tc.invalid)
			screen.Submit("id:" + id)
			configWrites.Wait()
			if !screen.Exists("id:" + id + "-error") {
				t.Fatal("invalid number has no inline explanation")
			}
			if tc.path == "retry.maxRetries" && tc.invalid == "1.5" {
				shot(screen, "ui-audit/pi-number-error")
			}
			if input := screen.Find("id:" + id); input.ID != inputID || !input.Props.Invalid {
				t.Fatalf("invalid field identity/state: id=%v want=%v invalid=%v", input.ID, inputID, input.Props.Invalid)
			}
			saved, err := os.ReadFile(path)
			if err != nil || string(saved) != string(raw) {
				t.Fatalf("invalid number changed file: %s %v", saved, err)
			}
			screen.Clear("id:" + id)
			screen.Type("id:"+id, "2")
			screen.Submit("id:" + id)
			configWrites.Wait()
			if screen.Exists("id:"+id+"-error") || screen.Find("id:"+id).Props.Invalid {
				t.Fatal("valid edit retained the error")
			}
			if value, _ := piFloat64(a.piSettingValue(tc.path)); value != 2 {
				t.Fatalf("valid value=%v, want 2", value)
			}
			screen.Clear("id:" + id)
			screen.Type("id:"+id, "1.5")
			screen.Focus("id:blur-target")
			if !screen.Exists("id:" + id + "-error") {
				t.Fatal("blur rejected a number without feedback")
			}
			screen.Clear("id:" + id)
			screen.Type("id:"+id, "2")
			screen.Submit("id:" + id)
			if screen.Exists("id:" + id + "-error") {
				t.Fatal("correcting to the saved value retained the error")
			}
			screen.Focus("id:" + id)
			screen.Key("up")
			if value, _ := piFloat64(a.piSettingValue(tc.path)); value != 3 {
				t.Fatalf("up arrow value=%v, want 3", value)
			}
			screen.Key("down")
			if value, _ := piFloat64(a.piSettingValue(tc.path)); value != 2 {
				t.Fatalf("down arrow value=%v, want 2", value)
			}
			configWrites.Wait()
		})
	}
}
