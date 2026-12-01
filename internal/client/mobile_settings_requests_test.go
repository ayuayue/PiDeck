package client

import (
	"net/http"
	"testing"

	"example.com/pideck/internal/remotewire"
)

func TestMobilePollingKeepsSlowSessionReads(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusBadRequest} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			a, posts := newSessionReadTestApp(t)
			client, reads := newSessionReadServer(t)
			a.client = client
			a.connected.Set(true)
			a.active.Set("s1")
			a.startPolling()
			pending := make(map[string]pendingSessionRead)
			for range 3 {
				read := nextSessionRead(t, reads)
				pending[read.path] = read
			}
			transcriptSeq, optionsSeq := a.transcriptSeq, a.optionsSeq
			// Re-enter the actual polling loop while all three replies wait.
			// No timer or network timing decides whether a read is replaced.
			for range 3 {
				a.startPolling()
			}
			if a.transcriptSeq != transcriptSeq || a.optionsSeq != optionsSeq {
				t.Fatalf("poll replaced pending reads: transcript %d -> %d, options %d -> %d", transcriptSeq, a.transcriptSeq, optionsSeq, a.optionsSeq)
			}
			replySessionRead(t, posts, pending["/api/state"], http.StatusOK, remotewire.Snapshot{})
			replySessionRead(t, posts, pending["/api/session/s1"], status, remotewire.Transcript{Title: "slow result", Messages: []remotewire.Message{{Turn: 1, Role: "user", Text: "arrived"}}})
			replySessionRead(t, posts, pending["/api/session/s1/options"], status, remotewire.Options{Model: "slow-model"})
			if a.transcriptBusy.GetUntracked() || a.optionsBusy.GetUntracked() {
				t.Fatal("completed slow reads left the page loading")
			}
			if status == http.StatusOK && (a.activeTitle.GetUntracked() != "slow result" || a.options.GetUntracked().Model != "slow-model") {
				t.Fatal("slow replies did not populate the session")
			}
			a.startPolling()
			if a.transcriptSeq != transcriptSeq+1 {
				t.Fatal("completed transcript read blocked the next poll")
			}
			wantOptionsSeq := optionsSeq
			if status != http.StatusOK {
				wantOptionsSeq++
			}
			if a.optionsSeq != wantOptionsSeq {
				t.Fatalf("next options poll sequence = %d, want %d", a.optionsSeq, wantOptionsSeq)
			}
			for range 3 {
				a.startPolling()
			}
			if a.transcriptSeq != transcriptSeq+1 || a.optionsSeq != wantOptionsSeq {
				t.Fatal("later polls replaced a slow refresh after the initial read")
			}
		})
	}
}

func TestMobileSettingWritesIgnorePreviousVisit(t *testing.T) {
	for _, setting := range []string{"backend", "model", "thinking"} {
		for _, navigation := range []string{"session", "same session", "connection"} {
			for _, status := range []int{http.StatusOK, http.StatusBadRequest} {
				t.Run(setting+"/"+navigation+"/"+http.StatusText(status), func(t *testing.T) {
					a, posts := newVisitCallbackMobileApp(t)
					client, reads := newSessionReadServer(t)
					a.client = client
					a.active.Set("s1")
					a.sessionSeq = 1
					switch setting {
					case "backend":
						a.chooseBackend(remotewire.Backend{ID: "acp:fixture", Name: "Old backend"})
					case "model":
						a.chooseModel(remotewire.Model{Provider: "fixture", ID: "old"})
					case "thinking":
						a.chooseThinking("high")
					}
					old := nextSessionRead(t, reads)
					id := "s1"
					switch navigation {
					case "session":
						id = "s2"
					case "connection":
						a.client = newSessionReadClient(client)
					}
					openSessionForReadTest(t, a, posts, reads, id)
					a.sendErr.Set("current send error")
					a.transcriptErr.Set("current read error")
					a.notice.Set("current notice")
					seq := a.optionsSeq
					replySessionRead(t, posts, old, status, map[string]bool{"ok": true})
					if a.sendErr.GetUntracked() != "current send error" || a.transcriptErr.GetUntracked() != "current read error" || a.notice.GetUntracked() != "current notice" || a.optionsSeq != seq || a.stateLoading {
						t.Fatalf("previous %s write changed the current visit: send=%q transcript=%q notice=%q options=%d -> %d stateLoading=%v", setting, a.sendErr.GetUntracked(), a.transcriptErr.GetUntracked(), a.notice.GetUntracked(), seq, a.optionsSeq, a.stateLoading)
					}
				})
			}
		}
	}
}

func TestMobileModeWriteWaitsForPreviousWrite(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusBadRequest} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			a, posts := newVisitCallbackMobileApp(t)
			client, reads := newSessionReadServer(t)
			a.client = client
			a.active.Set("s1")
			a.chooseMode(modeGoal)
			first := nextSessionRead(t, reads)
			if !a.modeBusy.GetUntracked() {
				t.Fatal("pending mode write did not disable mode selection")
			}
			a.chooseMode(modePlan)
			replySessionRead(t, posts, first, status, map[string]string{"mode": modeGoal})
			if a.modeBusy.GetUntracked() {
				t.Fatal("completed mode write left mode selection disabled")
			}
			if status == http.StatusOK {
				state := nextSessionRead(t, reads)
				if state.path != "/api/state" {
					t.Fatalf("duplicate mode write escaped while the first waited: %s", state.path)
				}
				replySessionRead(t, posts, state, http.StatusOK, remotewire.Snapshot{})
			}
			a.chooseMode(modePlan)
			next := nextSessionRead(t, reads)
			if next.path != "/api/sessions/s1/mode" {
				t.Fatalf("mode request did not resume after completion: %s", next.path)
			}
			replySessionRead(t, posts, next, http.StatusOK, map[string]string{"mode": modePlan})
			if a.mode.GetUntracked() != modePlan {
				t.Fatalf("next mode reply did not apply: %q", a.mode.GetUntracked())
			}
		})
	}
}
