//go:build !js && !android && !ios

package workbench

// The chat: turns with their tools, the composer, and the empty state.

import (
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// toolRow is one tool call: its verb and target, a live line while it
// runs, and its output or diff once the user opens it. While a call runs
// its row opens by itself, so output arrives in place; the user's own
// choice then wins. The state lives on the session, keyed by the call, so
// toolRow is one tool call inside a process group: its verb and target, a
// live line while it runs, and its output or diff once the user opens it.
// While a call runs its row opens by itself, so output arrives in place;
// the user's own choice then wins. The state lives on the session, keyed by
// the call, so a rebuild never closes a row the user opened.
func (a *app) toolRow(s *session, run func() toolRun) core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		key := s.ID + "/tool/" + run().CallID
		running := func() bool { return run().Status == chat.Running }
		open := func() bool {
			s.uiSeq.Get() // redraw when a row opens or closes
			return s.toolOpen(key, running() || toolRunHasAsk(run()))
		}
		hasBody := func() bool {
			r := run()
			return r.Ask != nil || r.Invocation != "" || toolBodyText(r) != "" || len(r.NestedRuns) > 0
		}
		sizes := a.processSizes()
		header := core.Dynamic(func(cx *core.Scope) core.Node {
			current := run()
			return viewkit.ToolRow(cx, viewkit.ToolLine{
				Glyph:   func() *core.SVG { return toolIcon(current) },
				Verb:    apptext.T(current.Action),
				Detail:  shorten(current.Detail, 140),
				Added:   current.Added,
				Removed: current.Removed,
				Nested:  len(current.Nested) + len(current.NestedRuns),
				Time:    func() string { return toolTime(run(), a.clock.Get()) },
				Running: current.Status == chat.Running,
				Pending: current.Status == chat.Running && current.Start.IsZero(),
				Failed:  current.IsError,
				Open:    open(),
				HasBody: hasBody(),
			}, sizes)
		})
		body := core.Show{When: func() bool { return open() && hasBody() }, Then: func(cx *core.Scope) core.Node {
			return core.View{Style: core.Style{MinWidth: core.Pt(0), MaxHeight: core.Pt(320), Borders: core.Edges{Top: 1},
				BorderColors: core.EdgeColors{Top: colors.Now().Line}}, Children: []core.Node{
				core.Scroll{TestID: "tool-output", Style: core.Style{MinWidth: core.Pt(0)}, Children: []core.Node{
					core.View{Style: core.Style{Padding: core.Edges{Top: 8, Bottom: 8, Left: viewkit.ContentLeft(sizes), Right: scrollbarGutter}, Gap: 4}, Children: []core.Node{
						core.Dynamic(func(cx *core.Scope) core.Node { return core.Group(a.toolBodyNodes(cx, run())) }),
					}},
				}},
			}}
		}}
		row := core.View{
			OnPress: func(core.PressEvent) {
				if !hasBody() {
					return
				}
				s.toggleOpen(key)
			},
			Role: core.RoleButton, LabelFunc: func() string {
				r := run()
				return strings.TrimSpace(r.Action + " " + r.Detail)
			},
			StyleFunc: func() core.Style {
				st := core.Style{MinWidth: core.Pt(0), CornerRadius: 8, Background: core.Transparent, Overflow: core.Hidden,
					FocusVisible: ui.FocusRing(cx, -2)}
				if hasBody() {
					st.Hover = &core.Style{Background: ui.Mix(colors.Background(), colors.Text(), 0.04)}
				}
				if open() {
					st.Background = ui.Mix(colors.Background(), colors.Text(), 0.03)
				}
				return st
			},
			Children: []core.Node{
				header,
				body,
			},
		}
		// The header cuts a command to one line; resting on the row reads the
		// whole of it. An open row already shows it in its body, so the hint
		// stays away while the user reads there.
		hinted := base.Tooltip{
			Trigger:   row,
			Style:     core.Style{MinWidth: core.Pt(0)},
			Placement: core.PlaceBottom,
			Delay:     350 * time.Millisecond,
			Disabled:  open() || strings.TrimSpace(run().Invocation) == "",
			Children: []core.Node{core.Dynamic(func(cx *core.Scope) core.Node {
				return toolHintCard(cx, func() string { return run().Invocation })
			})},
		}
		return core.View{Style: core.Style{MinWidth: core.Pt(0)}, Children: []core.Node{hinted, a.toolAttachments(s, run)}}
	})
}

// toolTime is how long a call has taken, as its row says it: a finished
// call's total, or what a running one has spent since it started — read from
// the app's clock, so the figure counts up while the row is in sight. An
// unrecorded completed duration reads as zero to keep the time column filled.
func toolTime(run toolRun, now time.Time) string {
	if run.Status == chat.Running {
		if run.Start.IsZero() {
			return ""
		}
		return viewkit.Duration(max(0, now.Sub(run.Start)))
	}
	return viewkit.Duration(time.Duration(max(0, run.DurationMs)) * time.Millisecond)
}

// toolIcon is the glyph of what a tool does.
func toolIcon(run toolRun) *core.SVG {
	switch {
	case run.Status == chat.Running:
		return lucide.Loader()
	case run.IsError:
		return lucide.CircleAlert()
	}
	switch run.Name {
	case "bash":
		return lucide.Terminal()
	case "read":
		return lucide.FileText()
	case "write":
		return lucide.FilePlus()
	case "edit":
		return lucide.Pencil()
	case "grep", "find":
		return lucide.Search()
	case "ls":
		return lucide.Folder()
	case "web_search", "websearch":
		return lucide.Globe()
	case "fetch_content", "webfetch", "web_fetch":
		return lucide.Link()
	case "todo", "todowrite":
		return lucide.ListChecks()
	case "task", "agent", "Agent", "delegate", "acp_delegate", "subagent":
		return lucide.Bot()
	case "codemode":
		return lucide.Code()
	}
	return lucide.Wrench()
}

// toolBodyText is what a row can show at all: output, a diff, or nested
// calls.
func toolBodyText(run toolRun) string {
	if run.Diff != "" {
		return run.Diff
	}
	if run.Output != "" {
		return run.Output
	}
	if len(run.NestedRuns) > 0 {
		var parts []string
		for _, nested := range run.NestedRuns {
			line := strings.TrimSpace(nested.Action + " " + nested.Detail)
			if line == "" {
				line = nested.Name
			}
			if line != "" {
				parts = append(parts, line)
			}
		}
		if len(parts) > 0 {
			return strings.Join(parts, "\n")
		}
	}
	if len(run.Nested) > 0 {
		return strings.Join(run.Nested, "\n")
	}
	return ""
}

// toolBodyNodes is an open row's body: a diff colored by its signs, or the
// output as it came.
func (a *app) toolBodyNodes(cx *core.Scope, run toolRun) []core.Node {
	if run.Ask != nil {
		return []core.Node{a.askResultBody(cx, *run.Ask)}
	}
	colors := ui.ColorsOf(cx)
	size, rowLine := a.readingDetailFont(), a.readingDetailLine()
	var nodes []core.Node
	// The call first: the header cuts a command to one line, so the opened
	// row is where the whole of it is read.
	if text := strings.TrimSpace(run.Invocation); text != "" && text != run.Diff && text != run.Output {
		nodes = append(nodes, core.Text{Content: text, Selectable: core.SelectableOn,
			Style: core.Style{FontFamily: viewkit.MonoFont(), FontSize: size, LineHeight: rowLine}, StyleFunc: ui.Colored(colors.Muted)})
	}
	if run.Diff != "" {
		for _, line := range strings.Split(run.Diff, "\n") {
			c := colors.Code()
			bg := core.Transparent
			switch {
			case strings.HasPrefix(line, "+"):
				c, bg = colors.Up(), ui.Alpha(colors.Up(), 0.08)
			case strings.HasPrefix(line, "-"):
				c, bg = colors.Danger(), ui.Alpha(colors.Danger(), 0.07)
			case strings.HasPrefix(line, "@"):
				c = colors.Faint()
			}
			ink := c
			nodes = append(nodes, core.Text{Content: line, Selectable: core.SelectableOn,
				Style:     core.Style{FontFamily: viewkit.MonoFont(), FontSize: size, LineHeight: rowLine, Background: bg, Width: core.Pct(100)},
				StyleFunc: ui.Colored(func() core.Color { return ink })})
		}
		return nodes
	}
	for _, nested := range run.NestedRuns {
		label := strings.TrimSpace(nested.Action + " " + nested.Detail)
		if label == "" {
			label = nested.Name
		}
		if label != "" {
			nodes = append(nodes, core.Text{Content: "· " + label, Selectable: core.SelectableOn,
				Style: core.Style{FontFamily: viewkit.MonoFont(), FontSize: size, LineHeight: rowLine}, StyleFunc: ui.Colored(colors.Faint)})
		}
		if nested.Ask != nil {
			nodes = append(nodes, a.askResultBody(cx, *nested.Ask))
		} else if nested.Output != "" {
			nodes = append(nodes, core.Text{Content: nested.Output, Selectable: core.SelectableOn,
				Style: core.Style{FontFamily: viewkit.MonoFont(), FontSize: size, LineHeight: rowLine}, StyleFunc: ui.Colored(colors.Code)})
		}
	}
	for _, line := range run.Nested {
		nodes = append(nodes, core.Text{Content: "· " + line, Selectable: core.SelectableOn,
			Style: core.Style{FontFamily: viewkit.MonoFont(), FontSize: size, LineHeight: rowLine}, StyleFunc: ui.Colored(colors.Faint)})
	}
	out := run.Output
	if out == "" && len(run.NestedRuns) == 0 {
		out = "（没有输出）"
	}
	if out != "" {
		nodes = append(nodes, core.Text{Content: out, Selectable: core.SelectableOn,
			Style: core.Style{FontFamily: viewkit.MonoFont(), FontSize: size, LineHeight: rowLine}, StyleFunc: ui.Colored(colors.Code)})
	}
	return nodes
}

// toolHintCard is the bubble a call's whole target is read in: the command
// as sent, on as many lines as it has, in the code face. It never takes the
// pointer, so it stays a hint rather than a panel.
func toolHintCard(cx *core.Scope, text func() string) core.Node {
	colors := ui.ColorsOf(cx)
	return core.View{Style: core.Style{CornerRadius: 7, Padding: core.Symmetric(6, 9), MaxWidth: core.Pt(560),
		Background: ui.Alpha(colors.Surface(), 1), BorderWidth: 1, BorderColor: colors.Border(),
		Shadows: []core.BoxShadow{ui.Shadow(0, 8, 22, 0, ui.Black(0.16))}},
		Children: []core.Node{core.Text{ContentFunc: text, MaxLines: 14, EllipsizeMode: core.EllipsizeTail,
			Style: core.Style{FontFamily: viewkit.MonoFont(), FontSize: 11.5, LineHeight: 16}, StyleFunc: ui.Colored(colors.Text)}}}
}

// errorRow is a failure and, when retry is not nil, how to try it again.
func (a *app) errorRow(text string, retry func()) core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		children := []core.Node{
			ui.Icon(lucide.CircleAlert, 16, colors.Danger),
			core.Text{Content: text, Style: core.Style{FlexGrow: 1, FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 12.5, LineHeight: 19},
				StyleFunc: ui.Colored(colors.Text)},
		}
		if retry != nil {
			children = append(children, ui.Button{Text: apptext.T("重试"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, OnPress: retry})
		}
		return core.View{StyleFunc: func() core.Style {
			return core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 10, Padding: core.Symmetric(10, 12),
				CornerRadius: ui.RadiusControl, Background: ui.Alpha(colors.Danger(), 0.07),
				BorderWidth: 1, BorderColor: ui.Alpha(colors.Danger(), 0.28)}
		}, Children: children}
	})
}
