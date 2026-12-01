package client

import (
	"fmt"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileRailLoadsHistoryInBatches(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	list := []remotewire.Session{{ID: "recent", Title: "Recent", Updated: time.Now().UnixMilli()}}
	for i := range 205 {
		list = append(list, remotewire.Session{ID: fmt.Sprint(i), Title: fmt.Sprintf("History %03d", i), Updated: time.Now().AddDate(0, 0, -10).UnixMilli()})
	}
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.state.Set(remotewire.Snapshot{Projects: []remotewire.Project{{Path: "project", Sessions: list}}})
		return core.Scroll{Style: core.Style{FlexGrow: 1, MinHeight: core.Pt(0)}, Children: []core.Node{core.Dynamic(func(cx *core.Scope) core.Node {
			return a.railSessionRows(cx, "project", a.state.Get().Projects[0].Sessions)
		})}}
	}, nsgotest.Size(320, 568), nsgotest.Environment(core.Environment{ReduceMotion: true}))
	checkCount := func(want int) {
		t.Helper()
		if got := len(app.QueryMounted("id:mobile-session")); got != want {
			t.Fatalf("mounted session rows = %d, want %d", got, want)
		}
	}
	checkCount(1)
	app.Press("id:mobile-sessions-more")
	checkCount(51)
	app.ScrollIntoView("id:mobile-sessions-next")
	app.Press("id:mobile-sessions-next")
	checkCount(101)
	// A regular state poll must not collapse or fully expand the window.
	app.Post(func() {
		next := append([]remotewire.Session(nil), list...)
		next[0].Title = "Updated recent"
		a.state.Set(remotewire.Snapshot{Projects: []remotewire.Project{{Path: "project", Sessions: next}}})
	})
	app.Settle()
	checkCount(101)
	for _, want := range []int{151, 201, 206} {
		app.ScrollIntoView("id:mobile-sessions-next")
		app.Press("id:mobile-sessions-next")
		checkCount(want)
	}
	if len(app.QueryMounted("id:mobile-sessions-next")) != 0 {
		t.Fatal("load more remains after the last history batch")
	}
	app.ScrollIntoView("text:History 204")
	app.Find("text:History 204")
	app.ScrollIntoView("id:mobile-sessions-fewer")
	app.Press("id:mobile-sessions-fewer")
	checkCount(1)
	app.ScrollIntoView("id:mobile-sessions-more")
	app.Press("id:mobile-sessions-more")
	checkCount(51)
}
