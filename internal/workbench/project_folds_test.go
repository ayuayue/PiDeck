//go:build !js && !android && !ios

package workbench

// Checks the rail keeps each project open or folded across a restart.

import (
	"os"
	"path/filepath"
	"testing"
)

// TestProjectFoldsPersist folds one of two projects through the rail's own
// path and reads the saved config back: the folded project must stay
// folded, the other open, as the next start would see them.
func TestProjectFoldsPersist(t *testing.T) {
	one, two := t.TempDir(), t.TempDir()
	built, screen := railFixture(t, one, two)
	waitProjects(t, screen, 2)
	screen.Post(func() { built.setProjectExpanded(built.workspaceOf(one), false) })
	screen.Settle()

	reopened, err := newStore(os.Getenv("PIDECK_V2_HOME"))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, w := range reopened.config().Workspaces {
		got[filepath.Clean(w.Path)] = w.Expanded
	}
	if open, ok := got[filepath.Clean(one)]; !ok || open {
		t.Fatalf("folded project saved as expanded=%v (found %v), want folded", open, ok)
	}
	if !got[filepath.Clean(two)] {
		t.Fatalf("untouched project saved as folded: %v", got)
	}

	screen.Post(func() { built.setAllProjectsExpanded(true) })
	screen.Settle()
	reopened, err = newStore(os.Getenv("PIDECK_V2_HOME"))
	if err != nil {
		t.Fatal(err)
	}
	for _, w := range reopened.config().Workspaces {
		if !w.Expanded {
			t.Fatalf("expand all left %q folded in the saved config", w.Path)
		}
	}
}
