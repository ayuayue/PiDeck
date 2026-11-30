//go:build !js && !android && !ios

package workbench

// Dragging the rail's project rows: a row dragged onto another row of its own
// group takes that row's place, and the rail switches to manual order so what
// the reader arranged is what is stored. The menu's up and down commands stay
// the keyboard-reachable way to do the same.

import (
	"github.com/nsgo-dev/nsgo/core"
)

// projectDragRowRef is one row's frame and project, so a drag can tell which
// row the pointer is over without another hit test.
type projectDragRowRef struct {
	ref *core.Ref
	ws  *workspace
}

// projectDragBind makes one project row draggable. The row keeps its own press:
// a pointer that stays inside the drag threshold still opens and selects its
// project, and only a longer move takes the gesture.
func (a *app) projectDragBind(w func() *workspace, row *core.View, rows *[]projectDragRowRef) {
	ref := new(core.Ref)
	row.Ref = ref
	*rows = append(*rows, projectDragRowRef{ref: ref, ws: w()})
	row.Responder = &core.Responder{
		Keep: true,
		Claims: []core.TouchClaim{{OnMove: true, Ask: func(e core.ResponderEvent) bool {
			delta := e.Gesture.Delta
			return delta.X*delta.X+delta.Y*delta.Y >= 16
		}}},
		OnGrant: func(core.ResponderEvent) {
			a.clearSessionHover()
			a.projectDragOnto.Set("")
		},
		OnMove: func(e core.ResponderEvent) {
			if e.Gesture.Touches != 1 {
				return
			}
			// Only a row of the dragged project's own group is a place to
			// land: the groups are shown apart, so a drop across them would
			// move a project into another group by accident.
			onto := projectRowAt(*rows, e.PagePosition)
			if onto == nil || onto == w() || projectGroupKey(onto) != projectGroupKey(w()) {
				a.projectDragOnto.Set("")
				return
			}
			a.projectDragOnto.Set(onto.key())
		},
		OnRelease: func(e core.ResponderEvent) {
			onto := projectRowAt(*rows, e.PagePosition)
			a.projectDragOnto.Set("")
			if onto == nil || onto == w() {
				return
			}
			a.moveProjectOnto(w(), onto)
		},
		OnTerminate: func(core.ResponderEvent) { a.projectDragOnto.Set("") },
	}
}

// projectRowAt is the row whose frame holds at, if any. Rows do not move while
// one is dragged, so their frames from the last commit still say which row the
// pointer is over.
func projectRowAt(rows []projectDragRowRef, at core.Point) *workspace {
	for _, row := range rows {
		if bounds, ok := row.ref.Bounds(); ok && bounds.Contains(at) {
			return row.ws
		}
	}
	return nil
}

// projectDragTarget reports whether this row is the one a dragged project
// would land on, so its style can show where the drop goes.
func (a *app) projectDragTarget(w *workspace) bool {
	if w == nil {
		return false
	}
	return a.projectDragOnto.Get() == w.key()
}
