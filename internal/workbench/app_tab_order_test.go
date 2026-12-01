//go:build !js && !android && !ios

package workbench

// Checks the tab bar's order: pinned tabs first, then one run per project,
// with a divider where a run starts.

import (
	"slices"
	"testing"
	"time"
)

// TestTabPinsMigration keeps an older file's open tabs and starts with no
// pins, the shape version 9 adds.
func TestTabPinsMigration(t *testing.T) {
	c := config{Version: 8, Tabs: []string{"saved"}, LastSession: "saved"}
	migrateConfig(&c, nil)
	if c.Version != configVersion || len(c.TabPins) != 0 || !slices.Equal(c.Tabs, []string{"saved"}) || c.LastSession != "saved" {
		t.Fatalf("migrated config = %+v, want version %d and the saved tab", c, configVersion)
	}
}

func entryIDs(entries []tabBarEntry) []string {
	ids := make([]string, 0, len(entries))
	for _, entry := range entries {
		ids = append(ids, entry.ID)
	}
	return ids
}

func entryDividers(entries []tabBarEntry) []bool {
	dividers := make([]bool, 0, len(entries))
	for _, entry := range entries {
		dividers = append(dividers, entry.Divider)
	}
	return dividers
}

func TestTabBarOrderPinsFirst(t *testing.T) {
	projects := map[string]string{"a1": "A", "a2": "A", "b1": "B"}
	got := tabBarEntriesOf([]string{"a1", "b1", "a2"}, []string{"b1"}, func(id string) string { return projects[id] })
	if ids := entryIDs(got); len(ids) != 3 || ids[0] != "b1" || ids[1] != "a1" || ids[2] != "a2" {
		t.Fatalf("order = %v, want b1 then the A run", ids)
	}
	if dividers := entryDividers(got); dividers[0] || !dividers[1] || dividers[2] {
		t.Fatalf("dividers = %v, want one before the A run", dividers)
	}
}

func TestTabBarOrderGroupsProjects(t *testing.T) {
	projects := map[string]string{"a1": "A", "a2": "A", "b1": "B", "b2": "B"}
	got := tabBarEntriesOf([]string{"a1", "b1", "a2", "b2"}, nil, func(id string) string { return projects[id] })
	if ids := entryIDs(got); len(ids) != 4 || ids[0] != "a1" || ids[1] != "a2" || ids[2] != "b1" || ids[3] != "b2" {
		t.Fatalf("order = %v, want the A run before the B run", ids)
	}
	if dividers := entryDividers(got); dividers[0] || dividers[1] || !dividers[2] || dividers[3] {
		t.Fatalf("dividers = %v, want one before the B run", dividers)
	}
}

func TestTabBarOrderLooseAfterGroups(t *testing.T) {
	projects := map[string]string{"loose": "", "a1": "A"}
	got := tabBarEntriesOf([]string{"loose", "a1"}, nil, func(id string) string { return projects[id] })
	if ids := entryIDs(got); len(ids) != 2 || ids[0] != "a1" || ids[1] != "loose" {
		t.Fatalf("order = %v, want the project run then the loose tab", ids)
	}
	if dividers := entryDividers(got); dividers[0] || !dividers[1] {
		t.Fatalf("dividers = %v, want one before the loose tab", dividers)
	}
}

func TestTabBarOrderIgnoresClosedPins(t *testing.T) {
	got := tabBarEntriesOf([]string{"a1"}, []string{"gone"}, func(string) string { return "" })
	if ids := entryIDs(got); len(ids) != 1 || ids[0] != "a1" || got[0].Pinned || got[0].Divider {
		t.Fatalf("entries = %+v, want the open tab alone", got)
	}
}

func TestTabPinKeepsTabAtFront(t *testing.T) {
	project := t.TempDir()
	built, screen := railFixture(t, project)
	screen.WaitFor("id:project-row", 5*time.Second)
	screen.Post(func() {
		ws := built.workspaceOf(project)
		first := built.blankSession("pin-a", ws, "甲")
		second := built.blankSession("pin-b", ws, "乙")
		ws.Sessions.Set([]*session{first, second})
		built.addTab(first.ID)
		built.addTab(second.ID)
		built.togglePinTab(second.ID)
	})
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return screen.Exists("id:tab-pin-pin-b")
	})
	if screen.Exists("id:tab-close-pin-b") {
		t.Fatal("a pinned tab still shows a close button")
	}
	if got := built.tabBarOrder(); len(got) != 2 || got[0] != "pin-b" || got[1] != "pin-a" {
		t.Fatalf("order = %v, want the pinned tab first", got)
	}
	if pins := built.st.config().TabPins; len(pins) != 1 || pins[0] != "pin-b" {
		t.Fatalf("stored pins = %v, want pin-b", pins)
	}

	screen.RightClick("id:tab >> nth=0")
	screen.WaitFor("text:取消固定", 5*time.Second)
	screen.Press("text:取消固定")
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return !screen.Exists("id:tab-pin-pin-b")
	})
	if got := built.tabBarOrder(); len(got) != 2 || got[0] != "pin-a" || got[1] != "pin-b" {
		t.Fatalf("order after unpinning = %v, want the open order back", got)
	}
	if pins := built.st.config().TabPins; len(pins) != 0 {
		t.Fatalf("stored pins after unpinning = %v, want none", pins)
	}
}

func TestTabBarGroupsProjectsOnScreen(t *testing.T) {
	first, second := t.TempDir(), t.TempDir()
	built, screen := railFixture(t, first, second)
	waitProjects(t, screen, 2)
	screen.Post(func() {
		a := built.workspaceOf(first)
		b := built.workspaceOf(second)
		a1 := built.blankSession("group-a1", a, "甲一")
		b1 := built.blankSession("group-b1", b, "乙一")
		a2 := built.blankSession("group-a2", a, "甲二")
		a.Sessions.Set([]*session{a1, a2})
		b.Sessions.Set([]*session{b1})
		built.addTab(a1.ID)
		built.addTab(b1.ID)
		built.addTab(a2.ID)
	})
	screen.WaitUntil(5*time.Second, func() bool {
		screen.Settle()
		return len(screen.Query("id:tab")) == 3
	})
	if got := built.tabBarOrder(); len(got) != 3 || got[0] != "group-a1" || got[1] != "group-a2" || got[2] != "group-b1" {
		t.Fatalf("order = %v, want the two projects gathered into runs", got)
	}
	dividers := screen.Query("id:tab-group-divider")
	if len(dividers) != 1 {
		t.Fatalf("dividers = %d, want one between the two projects", len(dividers))
	}
	if width := dividers[0].Bounds().Size.Width; width != 1 {
		t.Fatalf("project divider width = %v, want 1", width)
	}
	screen.Post(built.openFavorites)
	screen.WaitFor("id:tab-pane-divider", 5*time.Second)
	if width := screen.Find("id:tab-pane-divider").Bounds().Size.Width; width < 3 {
		t.Fatalf("pane tab divider width = %v, want at least 3", width)
	}
}
