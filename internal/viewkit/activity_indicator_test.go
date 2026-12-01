package viewkit

import (
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestActivityIndicatorLimitsMotion(t *testing.T) {
	const selector = "id:activity"
	var reduced *core.Signal[bool]
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		reduced = core.NewSignal(cx, false)
		return ActivityIndicator(16, func() string { return "Working" }, "activity", reduced.Get)
	}, nsgotest.Size(200, 120), nsgotest.ManualFrames(), nsgotest.Environment(core.Environment{ReduceMotion: false}))

	rotation := func() float32 { return app.Find(selector).Animated.Rotate }
	updates := 0
	last := rotation()
	for range 12 {
		app.Advance(time.Second / 60)
		angle := rotation()
		if angle != last {
			updates++
			last = angle
		}
	}
	if updates < 5 || updates > 6 {
		t.Fatalf("rotation updated %d times in 12 display frames, want 5 or 6", updates)
	}

	checkProgress := func(moving bool) {
		t.Helper()
		view := app.Find(selector)
		if view.Props.Role != core.RoleProgressBar || view.Props.Label != "Working" || !view.Props.Value.NoNow {
			t.Fatalf("progress role=%v, label=%q, value=%+v", view.Props.Role, view.Props.Label, view.Props.Value)
		}
		if size := view.Frame.Size; size.Width != 16 || size.Height != 16 {
			t.Fatalf("progress size=%v, want 16×16 pt", size)
		}
		before := rotation()
		app.Advance(200 * time.Millisecond)
		if after := rotation(); (after != before) != moving {
			t.Fatalf("rotation changed from %v to %v, want moving=%t", before, after, moving)
		}
	}
	checkProgress(true)
	app.Post(func() { reduced.Set(true) })
	app.Settle()
	checkProgress(false)

	app.SetEnvironment(core.Environment{ReduceMotion: true})
	app.Post(func() { reduced.Set(false) })
	app.Settle()
	checkProgress(false)

	app.SetEnvironment(core.Environment{ReduceMotion: false})
	checkProgress(true)
}
