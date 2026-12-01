package client

import (
	"fmt"
	"testing"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func mobileOptionsFixture() remotewire.Options {
	opts := remotewire.Options{Model: "m0", Provider: "fixture", Thinking: "low", Levels: []string{"low", "high"}}
	for i := 0; i < 24; i++ {
		opts.Backends = append(opts.Backends, remotewire.Backend{ID: fmt.Sprintf("acp:agent%d", i), Name: fmt.Sprintf("Agent %d", i)})
		opts.Models = append(opts.Models, remotewire.Model{ID: fmt.Sprintf("m%d", i), Name: fmt.Sprintf("Model %d", i), Provider: "fixture"})
	}
	return opts
}

func TestMobileOptionChipsPrioritizeSelection(t *testing.T) {
	for _, chip := range []string{"mobile-model", "mobile-thinking"} {
		t.Run(chip, func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a := newMobileApp(cx)
				a.active.Set("s1")
				a.options.Set(mobileOptionsFixture())
				return core.View{Children: []core.Node{a.composer(cx), a.optionsSheet()}}
			}, nsgotest.Size(320, 568), nsgotest.Environment(core.Environment{ReduceMotion: true}))
			shot(app, "mobile/composer-"+chip)
			app.Press("id:" + chip)
			shot(app, "mobile/picker-"+chip)
			target, other := "mobile-model-row", "mobile-level"
			if chip == "mobile-thinking" {
				target, other = other, target
			}
			first := app.FindMounted("id:" + target + " >> nth=0").WindowFrame()
			backend := app.FindMounted("id:mobile-backend-row >> nth=0").WindowFrame()
			otherFrame := app.FindMounted("id:" + other + " >> nth=0").WindowFrame()
			if first.Origin.Y >= backend.Origin.Y || first.Origin.Y >= otherFrame.Origin.Y {
				t.Fatalf("%s did not prioritize its choices: target=%v backend=%v other=%v", chip, first, backend, otherFrame)
			}
			if first.Origin.Y < 0 || first.Origin.Y+first.Size.Height > 568 {
				t.Fatalf("%s choices are outside the phone viewport: %v", chip, first)
			}
			app.Scroll("id:mobile-options-scroll", 240)
			if app.Find("id:mobile-options-scroll").Offset.Y <= 0 {
				t.Fatal("options ignored a scroll gesture")
			}
			app.Key("Escape")
			app.Press("id:" + chip)
			if offset := app.Find("id:mobile-options-scroll").Offset.Y; offset != 0 {
				t.Fatalf("reopening %s retained offset %v instead of showing its choices", chip, offset)
			}
		})
	}
}

// Android activates ancestor sheet pans before its native ScrollView sees a
// move. Check the mounted gesture path as well as the headless drag behavior.
func TestMobileOptionsFingerScroll(t *testing.T) {
	for _, thinking := range []bool{false, true} {
		t.Run(fmt.Sprintf("thinking=%v", thinking), func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			var a *mobileApp
			app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newMobileApp(cx)
				a.options.Set(mobileOptionsFixture())
				a.optionsThinking.Set(thinking)
				a.optionsOpen.Set(true)
				return a.optionsSheet()
			}, nsgotest.Size(320, 568), nsgotest.Environment(core.Environment{Idiom: core.IdiomPhone, ReduceMotion: true}))
			for p := app.Find("id:mobile-model-row >> nth=2"); p != nil; p = p.Parent {
				if p.Events.Has(nsgotest.EventPan) {
					t.Fatalf("picker ancestor %d intercepts native list drags", p.ID)
				}
			}
			app.Drag("id:mobile-model-row >> nth=2", core.Point{Y: -80})
			if !a.optionsOpen.GetUntracked() {
				t.Fatal("dragging a model dismissed the picker")
			}
			if offset := app.Find("id:mobile-options-scroll").Offset.Y; offset <= 0 {
				t.Fatalf("dragging a model did not scroll the list: offset=%v", offset)
			}
			app.Drag("id:mobile-options-scroll", core.Point{Y: 60})
			if !a.optionsOpen.GetUntracked() {
				t.Fatal("scrolling back dismissed the picker")
			}
			close := app.Find("id:mobile-options-close").WindowFrame()
			if close.Size.Width < 44 || close.Size.Height < 44 || close.Origin.Y < 0 || close.Origin.Y+close.Size.Height > 568 {
				t.Fatalf("close action is not a reachable touch target: %v", close)
			}
			app.Press("id:mobile-options-close")
			if a.optionsOpen.GetUntracked() {
				t.Fatal("close action left the picker open")
			}
		})
	}
}

func TestMobileOptionsWholeSheetScrolls(t *testing.T) {
	for _, height := range []core.Points{360, 568} {
		t.Run(fmt.Sprint(height), func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a := newMobileApp(cx)
				a.options.Set(mobileOptionsFixture())
				a.optionsOpen.Set(true)
				return a.optionsSheet()
			}, nsgotest.Size(320, height), nsgotest.Environment(core.Environment{ReduceMotion: true}))
			lastBackend := app.FindMounted("id:mobile-backend-row >> nth=23")
			var scroll *nsgotest.View
			for p := lastBackend.Parent; p != nil; p = p.Parent {
				if p.Kind == nsgotest.KindScroll {
					scroll = p
					break
				}
			}
			if scroll == nil {
				t.Fatal("backend list has no scrollable ancestor; it pushes model and thinking choices out of reach")
			}
			viewport := scroll.WindowFrame()
			if viewport.Size.Height <= 0 || viewport.Origin.Y < 0 || viewport.Origin.Y+viewport.Size.Height > height {
				t.Fatalf("options scroll viewport escapes the phone: %v, height=%v", viewport, height)
			}
			app.ScrollIntoView("id:mobile-backend-row >> nth=23")
			lastBackend = app.Find("id:mobile-backend-row >> nth=23")
			last := lastBackend.WindowFrame()
			if last.Origin.Y < viewport.Origin.Y || last.Origin.Y+last.Size.Height > viewport.Origin.Y+viewport.Size.Height+0.5 {
				t.Fatalf("last backend remains clipped after scrolling: row=%v viewport=%v", last, viewport)
			}
			if last.Origin.X+last.Size.Width > viewport.Origin.X+viewport.Size.Width-16+0.5 {
				t.Fatalf("backend row lacks scrollbar inset: row=%v viewport=%v", last, viewport)
			}
			app.ScrollIntoView("id:mobile-model-row >> nth=23")
			app.Find("id:mobile-model-row >> nth=23")
		})
	}
}
