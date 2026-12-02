//go:build !js && !android && !ios

package workbench

import (
	"strings"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// toolDiff stays mounted while output grows so measured rows and the reader's
// anchor survive. Source byte offsets identify lines across appended output.
func (a *app) toolDiff(cx *core.Scope, run func() toolRun) core.Node {
	type source struct {
		lines   []string
		offsets []int
	}
	raw := core.NewMemo(cx, func() string { return run().Diff })
	data := core.NewMemoFunc(cx, func() source {
		lines := strings.Split(raw.Get(), "\n")
		offsets := make([]int, len(lines))
		for i := 1; i < len(lines); i++ {
			offsets[i] = offsets[i-1] + len(lines[i-1]) + 1
		}
		return source{lines, offsets}
	}, nil)
	colors := ui.ColorsOf(cx)
	return core.List{
		TestID: "tool-output", Count: func() int { return len(data.Get().lines) },
		Key:                            func(i int) any { return data.Get().offsets[i] },
		MaintainVisibleContentPosition: &core.VisibleContentPosition{AutoscrollToBottomThreshold: viewkit.PanelInset},
		Gap:                            4,
		EstimatedSize:                  a.readingDetailLine() * core.Points(max(1, cx.Env().FontScale())),
		Style: core.Style{MinWidth: core.Pt(0), MaxHeight: core.Pt(320), Padding: core.Edges{
			Top: 8, Bottom: 8, Left: viewkit.ContentLeft(a.processSizes()), Right: scrollbarGutter}},
		Row: func(cx *core.Scope, row core.ListRow) core.Node {
			return core.Dynamic(func(cx *core.Scope) core.Node {
				line := data.Get().lines[row.Index()]
				ink, bg := colors.Code(), core.Transparent
				switch {
				case strings.HasPrefix(line, "+"):
					ink, bg = colors.Up(), ui.Alpha(colors.Up(), 0.08)
				case strings.HasPrefix(line, "-"):
					ink, bg = colors.Danger(), ui.Alpha(colors.Danger(), 0.07)
				case strings.HasPrefix(line, "@"):
					ink = colors.Faint()
				}
				return core.Text{Content: line, Selectable: core.SelectableOn,
					Style:     core.Style{FontFamily: viewkit.MonoFont(), FontSize: a.readingDetailFont(), LineHeight: a.readingDetailLine(), Background: bg, Width: core.Pct(100)},
					StyleFunc: ui.Colored(func() core.Color { return ink })}
			})
		},
	}
}
