package viewkit

import (
	"math"
	"time"

	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// ActivityIndicator reports indeterminate progress in the same space when
// the app or system asks for reduced motion.
func ActivityIndicator(size core.Points, label func() string, testID string, reduce func() bool) core.Node {
	if size <= 0 {
		size = 32
	}
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		indicator := base.Progress{
			LabelFunc: label, TestID: testID, Indeterminate: func() bool { return true },
			Style:      core.Style{Width: core.Pt(size), Height: core.Pt(size), FlexShrink: 0},
			TrackStyle: core.Style{Display: core.DisplayNone},
		}
		if cx.Env().ReduceMotion() || (reduce != nil && reduce()) {
			indicator.Children = []core.Node{ui.Icon(lucide.LoaderCircle, size, colors.Accent)}
			return indicator
		}

		turn := core.NewAnimatedValue(cx, 0)
		spin := core.ValueKeyframes(turn, core.KeyframeTiming{Duration: 1400 * time.Millisecond, Iterations: core.Forever},
			core.Stops(0, 360)...)
		// A small busy ring can redraw for as long as an operation runs.
		cx.StartAnimation(core.AtFrameRate(spin, 30), nil)
		indicator.Style.Animated = &core.AnimatedStyle{Rotate: turn}
		indicator.Children = []core.Node{core.Canvas{
			Style: core.Style{FlexGrow: 1},
			Draw: func(d *core.Drawing, s core.Size) {
				diameter := float32(min(s.Width, s.Height))
				if diameter <= 0 {
					return
				}
				width := min(diameter/10, 3)
				radius := (diameter - width) / 2
				x, y := float32(s.Width)/2, float32(s.Height)/2
				palette := colors.Now()
				d.SetLineWidth(width).SetLineCap(core.CapRound)
				d.BeginPath().Arc(x, y, radius, 0, 2*math.Pi, false).SetStrokeColor(palette.Line).Stroke()
				d.BeginPath().Arc(x, y, radius, -math.Pi/2, 0, false).SetStrokeColor(palette.Accent).Stroke()
			},
		}}
		return indicator
	})
}
