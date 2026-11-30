//go:build !js && !android && !ios

package workbench

import (
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestPiSettingsHelpCatalogs(t *testing.T) {
	for _, language := range []string{"en-US", "zh-TW", "ja-JP", "ko-KR", "ru-RU", "fr-FR"} {
		t.Run(language, func(t *testing.T) {
			var missing []string
			for _, spec := range piSettingSpecs() {
				if strings.TrimSpace(apptext.Catalogs[language][spec.Help]) == "" {
					missing = append(missing, spec.Path)
				}
			}
			if len(missing) != 0 {
				t.Errorf("%s has no help translation for %d schema fields: %s", language, len(missing), strings.Join(missing, ", "))
			}
		})
	}
}

func TestPiSettingsHelpRenderedForEverySchemaField(t *testing.T) {
	previous := apptext.CurrentLanguage()
	apptext.SetLanguage("en-US")
	t.Cleanup(func() { apptext.SetLanguage(previous) })
	for _, spec := range piSettingSpecs() {
		t.Run(spec.Path, func(t *testing.T) {
			screen, _ := piHelpRowScreen(t, spec, 360)
			id := piSettingID(spec.Path)
			help := screen.Find("id:" + id + "-help")
			if help.Text != apptext.T(spec.Help) || strings.TrimSpace(help.Text) == "" {
				t.Fatalf("%s help = %q, want %q", spec.Path, help.Text, apptext.T(spec.Help))
			}
			if help.MaxLines != 0 || help.Ellipsize == core.EllipsizeTail {
				t.Fatalf("%s help is truncated: maxLines=%d ellipsize=%v", spec.Path, help.MaxLines, help.Ellipsize)
			}
			label := screen.Find("id:" + id + "-label").Bounds()
			if help.Bounds().Origin.Y < label.Origin.Y+label.Size.Height {
				t.Fatalf("%s help is not below its label: label=%v help=%v", spec.Path, label, help.Bounds())
			}
			piHelpWithinColumn(t, screen, help)
		})
	}
}

func TestPiSettingsHelpWrapKeepsControlsInsideColumn(t *testing.T) {
	previous := apptext.CurrentLanguage()
	apptext.SetLanguage("en-US")
	t.Cleanup(func() { apptext.SetLanguage(previous) })
	for _, path := range []string{"defaultProvider", "defaultThinkingLevel", "hideThinkingBlock", "retry.maxRetries"} {
		t.Run(path, func(t *testing.T) {
			spec, ok := piSettingSpecByPath(path)
			if !ok {
				t.Fatal("setting not found:", path)
			}
			screen, _ := piHelpRowScreen(t, spec, 280)
			id := piSettingID(path)
			help := screen.Find("id:" + id + "-help")
			if help.Bounds().Size.Height <= 18 {
				t.Fatalf("narrow help did not wrap: %q bounds=%v", help.Text, help.Bounds())
			}
			piHelpWithinColumn(t, screen, help)
			control := screen.Find("id:" + id)
			if spec.Kind == piSettingBool {
				// Switches extend their hit target outside the visible track.
				control = control.Children[0]
			}
			piHelpWithinColumn(t, screen, control)
		})
	}
}

func TestPiSettingsHelpPreservesTooltipAndInputIdentity(t *testing.T) {
	previous := apptext.CurrentLanguage()
	apptext.SetLanguage("en-US")
	t.Cleanup(func() { apptext.SetLanguage(previous) })
	spec, ok := piSettingSpecByPath("defaultProvider")
	if !ok {
		t.Fatal("default provider setting not found")
	}
	screen, built := piHelpRowScreen(t, spec, 420)
	id := piSettingID(spec.Path)
	screen.Find("id:" + id + "-help")
	screen.Hover("id:" + id + "-label")
	screen.Advance(600 * time.Millisecond)
	tooltip := apptext.T("修改后由之后启动的 pi 进程使用。") + "\n" + apptext.T("默认值：%s", apptext.T(piSettingDefaultText(spec))) + "\n" + apptext.T("当前使用默认值")
	if tip := screen.WaitFor("text:"+tooltip, 5*time.Second); tip.Text != tooltip {
		t.Fatalf("tooltip = %q, want %q", tip.Text, tooltip)
	}
	screen.HoverOut()
	screen.Focus("id:" + id)
	inputID := screen.Find("id:" + id).ID
	screen.Type("id:"+id, "draft-provider")
	screen.Post(func() { built.piSetRev.Update(func(n int) int { return n + 1 }) })
	screen.Settle()
	screen.Resize(280, 480)
	field := screen.Find("id:" + id)
	if field.ID != inputID || !field.Focused || field.Text != "draft-provider" {
		t.Fatalf("help layout rebuilt the input or lost its draft: id=%v want=%v focused=%v text=%q", field.ID, inputID, field.Focused, field.Text)
	}
	piHelpWithinColumn(t, screen, field)
}

func TestPiSettingsPageKeepsDraftDuringRevision(t *testing.T) {
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, piSet: piSettingsFromRoot(map[string]any{}, true), piSetRev: core.NewSignal(cx, 0)}
		return a.settingsPi()
	}, nsgotest.Size(800, 700))
	id := "id:" + piSettingID("defaultProvider")
	screen.WaitFor(id, 5*time.Second)
	screen.Type(id, "draft-provider")
	before := screen.Find(id).ID
	screen.Post(func() { a.piSetRev.Update(func(n int) int { return n + 1 }) })
	screen.Settle()
	if field := screen.Find(id); field.ID != before || !field.Focused || field.Text != "draft-provider" {
		t.Fatalf("page revision interrupted input: id=%v want=%v focus=%v text=%q", field.ID, before, field.Focused, field.Text)
	}
}

func piHelpRowScreen(t *testing.T, spec piSettingSpec, width core.Points) (*nsgotest.App, *app) {
	t.Helper()
	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		built = &app{cx: cx, piSet: piSettingsFromRoot(map[string]any{}, true), piSetRev: core.NewSignal(cx, 0)}
		return core.View{TestID: "pi-help-viewport", Style: ui.FillRest.Merge(core.Style{FontFamily: cx.Theme().Sans, Padding: core.All(viewkit.PanelInset)}),
			Children: []core.Node{built.piSettingRow(spec)}}
	}, nsgotest.Size(width, 480), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))
	screen.WaitFor("id:"+piSettingID(spec.Path)+"-label", 5*time.Second)
	return screen, built
}

func piHelpWithinColumn(t *testing.T, screen *nsgotest.App, view *nsgotest.View) {
	t.Helper()
	viewport, bounds := screen.Find("id:pi-help-viewport").Bounds(), view.Bounds()
	if bounds.Size.Width <= 0 || bounds.Origin.X < viewport.Origin.X+viewkit.PanelInset-1 ||
		bounds.Origin.X+bounds.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
		t.Fatalf("%s overflows the settings column: bounds=%v viewport=%v", view.Props.TestID, bounds, viewport)
	}
}
