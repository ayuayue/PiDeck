package viewkit

import (
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
)

// ActivityIndicator reports indeterminate progress in the same space when
// the app or system asks for reduced motion.
func ActivityIndicator(size core.Points, label func() string, testID string, reduce func() bool) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		if cx.Env().ReduceMotion() || (reduce != nil && reduce()) {
			return base.Progress{LabelFunc: label, TestID: testID, Indeterminate: func() bool { return true },
				Style:      core.Style{Width: core.Pt(size), Height: core.Pt(size), FlexShrink: 0},
				TrackStyle: core.Style{Display: core.DisplayNone},
				Children:   []core.Node{ui.Icon(lucide.LoaderCircle, size, ui.ColorsOf(cx).Accent)}}
		}
		return ui.Spinner{Size: size, LabelFunc: label, TestID: testID}
	})
}
