//go:build !js && !android && !ios

package workbench

import (
	"path/filepath"
	"testing"
)

// TestPanelFoldsPersistPerProject checks a panel the user folded reads the
// same after a restart, that a project without its own choice follows the
// newest one, and that a project's own choice outlives a later one made
// elsewhere.
func TestPanelFoldsPersistPerProject(t *testing.T) {
	dir := t.TempDir()
	st, err := newStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	a := &app{st: st}
	a.cfg = st.config()
	one := &session{ID: "one", WS: filepath.Join(dir, "one"), Target: localTarget}
	two := &session{ID: "two", WS: filepath.Join(dir, "two"), Target: localTarget}
	sibling := &session{ID: "sibling", WS: one.WS, Target: localTarget}
	a.all = []*session{one, two, sibling}

	if a.panelOpen(one, panelDelegations, true) != true || a.panelOpen(one, panelTodo, false) != false {
		t.Fatal("a panel nobody chose for must keep its default")
	}
	a.togglePanel(one, panelDelegations, true)
	a.togglePanel(one, panelTodo, false)
	if a.panelOpen(sibling, panelDelegations, true) || !a.panelOpen(sibling, panelTodo, false) {
		t.Fatal("a session of the same project must read the project's choice")
	}
	if a.panelOpen(two, panelDelegations, true) || !a.panelOpen(two, panelTodo, false) {
		t.Fatal("a project without its own choice must follow the newest one")
	}
	a.setPanelOpen(two, panelTodo, false)
	if !a.panelOpen(one, panelTodo, false) {
		t.Fatal("a project's own choice must outlive a later one made elsewhere")
	}

	reopened, err := newStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	b := &app{st: reopened}
	b.cfg = reopened.config()
	if b.panelOpen(one, panelDelegations, true) || !b.panelOpen(one, panelTodo, false) || b.panelOpen(two, panelTodo, true) {
		t.Fatalf("choices did not survive a restart: %v", b.cfg.PanelOpen)
	}
	fresh := &session{ID: "fresh", WS: filepath.Join(dir, "three"), Target: localTarget}
	if b.panelOpen(fresh, panelTodo, true) {
		t.Fatal("a new project must start from the newest choice")
	}
}

// TestPanelOpenedForSessionYieldsToUser checks a panel the app opened for
// one session, as a new plan does, wins over the stored choice until the
// user presses it.
func TestPanelOpenedForSessionYieldsToUser(t *testing.T) {
	a := &app{}
	s := &session{ID: "plan", WS: t.TempDir(), Target: localTarget}
	a.setPanelOpen(s, panelTodo, false)
	s.openPanelOnce(panelTodo)
	if !a.panelOpen(s, panelTodo, false) {
		t.Fatal("a newly published plan must show open")
	}
	other := &session{ID: "other", WS: s.WS, Target: localTarget}
	if a.panelOpen(other, panelTodo, true) {
		t.Fatal("opening for one session must not change the project's choice")
	}
	a.togglePanel(s, panelTodo, false)
	if a.panelOpen(s, panelTodo, true) {
		t.Fatal("the user's press must replace the app's opening")
	}
}
