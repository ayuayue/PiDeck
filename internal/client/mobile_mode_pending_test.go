package client

import (
	"net/http"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileModePendingResetsForNextVisit(t *testing.T) {
	for _, navigation := range []string{"open", "close", "disconnect"} {
		t.Run(navigation, func(t *testing.T) {
			a, posts := newVisitCallbackMobileApp(t)
			client, reads := newSessionReadServer(t)
			a.client = client
			a.active.Set("s1")
			a.chooseMode(modeGoal)
			old := nextSessionRead(t, reads)
			switch navigation {
			case "close":
				a.closeSession()
			case "disconnect":
				a.disconnect()
				a.client = newSessionReadClient(client)
			}
			openSessionForReadTest(t, a, posts, reads, "s2")
			if a.modeBusy.GetUntracked() {
				t.Fatal("next visit inherited the previous mode write")
			}
			a.chooseMode(modePlan)
			current := nextSessionRead(t, reads)
			replySessionRead(t, posts, old, http.StatusBadRequest, nil)
			if !a.modeBusy.GetUntracked() || a.sendErr.GetUntracked() != "" {
				t.Fatal("previous mode callback changed the current pending write")
			}
			replySessionRead(t, posts, current, http.StatusOK, map[string]string{"mode": modePlan})
			if a.modeBusy.GetUntracked() || a.mode.GetUntracked() != modePlan {
				t.Fatal("current mode write did not complete")
			}
		})
	}
}

func TestMobileModeMenuDisablesWhileSaving(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.active.Set("s1")
		a.modeBusy.Set(true)
		a.composerPlusOpen.Set(true)
		return a.composerPlusSheet()
	}, nsgotest.Size(320, 568), nsgotest.Environment(core.Environment{ReduceMotion: true}))
	for _, id := range []string{"mobile-mode-plan", "mobile-mode-goal"} {
		if app.Enabled("id:" + id) {
			t.Fatalf("%s remains enabled while a mode write is pending", id)
		}
	}
	app.Post(func() { a.modeBusy.Set(false) })
	app.Settle()
	for _, id := range []string{"mobile-mode-plan", "mobile-mode-goal"} {
		if !app.Enabled("id:" + id) {
			t.Fatalf("%s remained disabled after saving", id)
		}
	}
}
