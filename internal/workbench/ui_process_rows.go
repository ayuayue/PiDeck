//go:build !js && !android && !ios

package workbench

import (
	"strings"

	"github.com/nsgo-dev/nsgo/core"
)

type processGroupRow struct {
	id       string
	member   processItem
	thinking bool
	run      toolRun
}

// processRows keeps the original compact groups and windows large groups by
// stable tool/message identity. Disclosure state remains on the session.
func (a *app) processRows(s *session, t func() turn, node func() processNode) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		rows := core.NewMemoFunc(cx, func() []processGroupRow {
			var rows []processGroupRow
			for _, member := range node().members {
				src := stepSource{s: s, turn: t, id: func() string { return member.step }}
				if member.part == 0 && strings.TrimSpace(src.thinking()) != "" {
					rows = append(rows, processGroupRow{id: "thinking:" + member.id, member: member, thinking: true})
				}
				for _, run := range blockRuns(src, member.part) {
					rows = append(rows, processGroupRow{id: "tool:" + run.CallID, member: member, run: run})
				}
			}
			return rows
		}, nil)
		return core.Show{When: func() bool { return len(rows.Get()) <= 24 },
			Then: func(*core.Scope) core.Node {
				return core.Each(func() []processItem { return node().members },
					func(m processItem) string { return m.id },
					func(cx *core.Scope, m func() processItem, _ func() int) core.Node { return a.memberRows(s, t, m) })
			},
			Else: func(*core.Scope) core.Node {
				return core.List{Viewport: core.ListViewportParent, TestID: "process-rows",
					Count: func() int { return len(rows.Get()) },
					Key:   func(i int) any { return rows.Get()[i].id },
					Gap:   4, EstimatedSize: max(a.processSizes().MinHeight,
						a.readingRowLine()*core.Points(max(1, cx.Env().FontScale()))+2*a.processSizes().PadV),
					Style: core.Style{MinWidth: core.Pt(0), FlexShrink: 0},
					Row: func(cx *core.Scope, row core.ListRow) core.Node {
						return core.Each(func() []processGroupRow {
							list, i := rows.Get(), row.Index()
							if i >= len(list) {
								return nil
							}
							return list[i : i+1]
						}, func(r processGroupRow) string { return r.id },
							func(cx *core.Scope, value func() processGroupRow, _ func() int) core.Node {
								if value().thinking {
									return a.thinkRow(s, stepSource{s: s, turn: t, id: func() string { return value().member.step }})
								}
								return a.toolRow(s, func() toolRun { return value().run })
							})
					}}
			},
		}
	})
}
