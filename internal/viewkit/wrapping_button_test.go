package viewkit

import (
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestWrappingButtonKeepsCustomColor(t *testing.T) {
	for _, test := range []struct {
		name    string
		variant ui.ButtonVariant
	}{
		{"primary", ui.ButtonPrimary},
		{"ghost", ui.ButtonGhost},
	} {
		t.Run(test.name, func(t *testing.T) {
			var tone *core.Signal[core.Color]
			var danger, accent core.Color
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				colors := ui.ColorsOf(cx)
				danger, accent = colors.Danger(), colors.Accent()
				tone = core.NewSignal(cx, danger)
				return WrappingButton(ui.Button{TestID: "custom-action", Text: "Delete selected models",
					Variant: test.variant, Color: tone.Get})
			}, nsgotest.Size(240, 120))
			before := screen.Find("id:custom-action").ID
			checkColor := func(want core.Color) {
				t.Helper()
				control := screen.Find("id:custom-action")
				if control.Style.Background != want {
					t.Errorf("custom fill = %#x, want %#x", control.Style.Background, want)
				}
				label := screen.Find("text:Delete selected models")
				if label.TextStyle.Color != ui.White(1) {
					t.Errorf("custom fill's text = %#x, want white", label.TextStyle.Color)
				}
				if control.ID != before {
					t.Error("changing the custom color replaced its button")
				}
			}
			checkColor(danger)
			screen.Post(func() { tone.Set(accent) })
			screen.Settle()
			checkColor(accent)
		})
	}
}
