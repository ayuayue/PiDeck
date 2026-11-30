//go:build !js && !android && !ios

package workbench

// Checks for reordering the rail's projects: the stored order a drag writes,
// and the rail a drag rearranges.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func dragProject(name string) *workspace {
	return &workspace{Path: name, Name: name}
}

// TestReorderProjectTakesTheTargetsPlace checks a move lands the dragged
// project at the target's index inside its group, both upwards and downwards.
func TestReorderProjectTakesTheTargetsPlace(t *testing.T) {
	a, b, c, d := dragProject("a"), dragProject("b"), dragProject("c"), dragProject("d")
	cases := []struct {
		name   string
		move   func([]*workspace) ([]*workspace, bool)
		wanted []*workspace
	}{
		{"down onto a later row", func(l []*workspace) ([]*workspace, bool) { return reorderProject(l, a, c) }, []*workspace{b, c, a, d}},
		{"up onto an earlier row", func(l []*workspace) ([]*workspace, bool) { return reorderProject(l, d, b) }, []*workspace{a, d, b, c}},
		{"down onto the last row", func(l []*workspace) ([]*workspace, bool) { return reorderProject(l, b, d) }, []*workspace{a, c, d, b}},
		{"up onto the first row", func(l []*workspace) ([]*workspace, bool) { return reorderProject(l, c, a) }, []*workspace{c, a, b, d}},
	}
	for _, tc := range cases {
		got, ok := tc.move([]*workspace{a, b, c, d})
		if !ok || !slices.Equal(got, tc.wanted) {
			t.Errorf("%s: order = %v, want %v", tc.name, names(got), names(tc.wanted))
		}
	}
	if _, ok := reorderProject([]*workspace{a, b}, a, a); ok {
		t.Error("dropping a project on itself moves it")
	}
}

// TestReorderProjectKeepsOtherGroupsPut checks a move inside one group leaves
// the rows of other groups and the chat folder where they were.
func TestReorderProjectKeepsOtherGroupsPut(t *testing.T) {
	chat := &workspace{Path: "chat", Chat: true}
	pinned := &workspace{Path: "p", Name: "p", Pinned: true}
	one := &workspace{Path: "one", Name: "one", Group: "工作"}
	loose := &workspace{Path: "loose", Name: "loose"}
	two := &workspace{Path: "two", Name: "two", Group: "工作"}
	list := []*workspace{pinned, one, chat, loose, two}

	got, ok := reorderProject(list, one, two)
	if !ok {
		t.Fatal("dropping inside a group was refused")
	}
	wanted := []*workspace{pinned, two, chat, loose, one}
	if !slices.Equal(got, wanted) {
		t.Fatalf("order = %v, want %v; the chat row and the other groups move", names(got), names(wanted))
	}
	if _, ok := reorderProject(list, loose, one); ok {
		t.Error("a drop across groups moved a project")
	}
	if _, ok := reorderProject(list, pinned, one); ok {
		t.Error("a drop from the pinned run onto a group moved a project")
	}
}

func names(list []*workspace) []string {
	out := make([]string, 0, len(list))
	for _, w := range list {
		out = append(out, w.Path)
	}
	return out
}

// TestProjectDragReordersWithinItsGroup drives a real drag on the rail: with
// creation time as the default the newest project is first, so dragging the
// last row onto the first moves it to the top and switches to manual order.
func TestProjectDragReordersWithinItsGroup(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	home := t.TempDir()
	alpha, beta, gamma := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	cfg := config{Version: 1, Theme: "system", SidebarOpen: true,
		Workspaces: []workspaceCfg{
			{Path: alpha, Name: "A", Added: time.Now().Add(-2 * time.Hour)},
			{Path: beta, Name: "B", Added: time.Now().Add(-time.Hour)},
			{Path: gamma, Name: "C", Added: time.Now()},
		}}
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}

	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = newApp(cx)
		return built.view()
	}, nsgotest.Size(1200, 800))
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:project-row")) == 3 })
	labels := func() []string {
		var out []string
		for _, row := range screen.Query("id:project-row") {
			out = append(out, row.Props.Label)
		}
		return out
	}
	if got := labels(); !slices.Equal(got, []string{"C", "B", "A"}) {
		t.Fatalf("default order = %v, want newest project first", got)
	}

	screen.DragTo("id:project-row >> nth=2", "id:project-row >> nth=0")
	screen.WaitUntil(5*time.Second, func() bool { return slices.Equal(labels(), []string{"A", "C", "B"}) })
	if got := labels(); !slices.Equal(got, []string{"A", "C", "B"}) {
		t.Fatalf("after the drag the rail shows %v, want A, C, B", got)
	}
	if mode := built.projectSortMode(); mode != "manual" {
		t.Fatalf("sort after a drag = %q, want manual", mode)
	}
	if got := built.cfg.ProjectSort; got != "manual" {
		t.Fatalf("stored sort = %q, want manual", got)
	}
}

// TestProjectDragRefusesADropAcrossGroups checks a row dragged onto a project
// outside its group is left alone: the rail keeps the order it had.
func TestProjectDragRefusesADropAcrossGroups(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	home := t.TempDir()
	member, mate, outsider := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	cfg := config{Version: 1, Theme: "system", SidebarOpen: true, ProjectSort: "manual",
		Workspaces: []workspaceCfg{
			{Path: member, Name: "member", Group: "工作"},
			{Path: mate, Name: "mate", Group: "工作"},
			{Path: outsider, Name: "outsider"},
		}}
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}

	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = newApp(cx)
		return built.view()
	}, nsgotest.Size(1200, 800))
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("id:project-row")) == 3 })
	labels := func() []string {
		var out []string
		for _, row := range screen.Query("id:project-row") {
			out = append(out, row.Props.Label)
		}
		return out
	}
	before := labels()
	if !slices.Equal(before, []string{"member", "mate", "outsider"}) {
		t.Fatalf("manual order = %v, want member, mate, outsider", before)
	}

	screen.DragTo("id:project-row >> nth=0", "id:project-row >> nth=2")
	screen.Settle()
	if got := labels(); !slices.Equal(got, before) {
		t.Fatalf("a drop across groups reordered the rail: %v", got)
	}
	if got := built.cfg.ProjectSort; got != "manual" {
		t.Fatalf("a refused drop changed the sort to %q", got)
	}
}
