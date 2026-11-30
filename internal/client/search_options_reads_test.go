package client

import (
	"net/http"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

// Network results and the debounce clock advance only when the test asks.
func newSearchOptionsReadApp(t *testing.T) (*mobileApp, *core.ManualClock, <-chan func()) {
	t.Helper()
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	posts := make(chan func(), 16)
	clock := core.NewManualClock(time.Time{})
	cx := core.NewRoot(core.RootOptions{CheckCommits: true, Clock: clock, Post: func(fn func()) { posts <- fn }})
	t.Cleanup(cx.Dispose)
	a := newMobileApp(cx)
	t.Cleanup(func() { a.client.close() })
	return a, clock, posts
}

func beginSearchRead(t *testing.T, a *mobileApp, clock *core.ManualClock, posts <-chan func(), reads <-chan pendingSessionRead, query string) pendingSessionRead {
	t.Helper()
	a.query.Set(query)
	a.scheduleSearch()
	clock.Advance(320 * time.Millisecond)
	runConnectionPost(t, posts)
	return nextSessionRead(t, reads)
}

func searchReadHits(title string) any {
	var hits []remotewire.Hit
	if title != "" {
		hits = []remotewire.Hit{{Session: "s1", Title: title, Snippet: title}}
	}
	return struct {
		Hits []remotewire.Hit `json:"hits"`
	}{Hits: hits}
}

func TestMobileSearchReadClearsPreviousQuery(t *testing.T) {
	a, clock, posts := newSearchOptionsReadApp(t)
	client, reads := newSessionReadServer(t)
	a.client = client
	a.openSearch()
	first := beginSearchRead(t, a, clock, posts, reads, "first")
	replySessionRead(t, posts, first, http.StatusOK, searchReadHits("first result"))
	if len(a.hits.GetUntracked()) != 1 {
		t.Fatal("first query did not publish its hit")
	}
	a.query.Set("second")
	a.scheduleSearch()
	if len(a.hits.GetUntracked()) != 0 || a.hitsQuery != "" || !a.hitsBusy.GetUntracked() {
		t.Fatalf("new query retained previous results: hits=%v query=%q busy=%v", a.hits.GetUntracked(), a.hitsQuery, a.hitsBusy.GetUntracked())
	}
}

func TestMobileSearchReadIgnoresPreviousOwner(t *testing.T) {
	for _, navigation := range []string{"close", "reopen", "reconnect", "session visit", "short query"} {
		for _, status := range []int{http.StatusOK, http.StatusInternalServerError} {
			t.Run(navigation+"/"+http.StatusText(status), func(t *testing.T) {
				a, clock, posts := newSearchOptionsReadApp(t)
				client, reads := newSessionReadServer(t)
				a.client = client
				a.openSearch()
				old := beginSearchRead(t, a, clock, posts, reads, "old")
				switch navigation {
				case "close":
					a.searchOpen.Set(false)
				case "reopen":
					a.searchOpen.Set(false)
					a.openSearch()
				case "reconnect":
					a.disconnect()
					a.client = newSessionReadClient(client)
					a.openSearch()
				case "session visit":
					a.sessionSeq++
					a.active.Set("s2")
				case "short query":
					a.query.Set("x")
					a.scheduleSearch()
				}
				replySessionRead(t, posts, old, status, searchReadHits("late result"))
				if len(a.hits.GetUntracked()) != 0 || a.hitsQuery != "" || a.hitsBusy.GetUntracked() || a.hitsErr.GetUntracked() != "" {
					t.Fatalf("old search published after %s: hits=%v query=%q busy=%v err=%q", navigation, a.hits.GetUntracked(), a.hitsQuery, a.hitsBusy.GetUntracked(), a.hitsErr.GetUntracked())
				}
			})
		}
	}
}

func TestMobileSearchReadKeepsLatestRequest(t *testing.T) {
	a, clock, posts := newSearchOptionsReadApp(t)
	client, reads := newSessionReadServer(t)
	a.client = client
	a.openSearch()
	old := beginSearchRead(t, a, clock, posts, reads, "first")
	current := beginSearchRead(t, a, clock, posts, reads, "second")
	replySessionRead(t, posts, current, http.StatusOK, searchReadHits("current"))
	replySessionRead(t, posts, old, http.StatusInternalServerError, map[string]string{"error": "old error"})
	if hits := a.hits.GetUntracked(); len(hits) != 1 || hits[0].Title != "current" || a.hitsQuery != "second" {
		t.Fatalf("late failure changed current search: hits=%v query=%q", hits, a.hitsQuery)
	}
}

func TestMobileOptionsReadKeepsLatestRequest(t *testing.T) {
	for _, reopen := range []bool{false, true} {
		t.Run(map[bool]string{false: "overlap", true: "reopen"}[reopen], func(t *testing.T) {
			a, _, posts := newSearchOptionsReadApp(t)
			client, reads := newSessionReadServer(t)
			a.client = client
			a.active.Set("s1")
			a.openOptions()
			old := nextSessionRead(t, reads)
			if reopen {
				a.optionsOpen.Set(false)
				a.openOptions()
			} else {
				a.loadOptions("s1")
			}
			current := nextSessionRead(t, reads)
			replySessionRead(t, posts, current, http.StatusOK, remotewire.Options{Model: "current", Mode: "goal"})
			replySessionRead(t, posts, old, http.StatusOK, remotewire.Options{Model: "old", Mode: "plan"})
			if opts := a.options.GetUntracked(); opts.Model != "current" || a.mode.GetUntracked() != "goal" {
				t.Fatalf("old request replaced current options: %+v, mode=%q", opts, a.mode.GetUntracked())
			}
		})
	}
}

func TestMobileOptionsReadIgnoresPreviousOwner(t *testing.T) {
	for _, navigation := range []string{"close", "disconnect", "reconnect", "switch session", "reopen session"} {
		for _, status := range []int{http.StatusOK, http.StatusInternalServerError} {
			t.Run(navigation+"/"+http.StatusText(status), func(t *testing.T) {
				a, _, posts := newSearchOptionsReadApp(t)
				client, reads := newSessionReadServer(t)
				a.client = client
				a.active.Set("s1")
				a.openOptions()
				old := nextSessionRead(t, reads)
				wantModel := ""
				switch navigation {
				case "close":
					a.optionsOpen.Set(false)
				case "disconnect":
					a.disconnect()
				case "reconnect":
					a.disconnect()
					a.client = newSessionReadClient(client)
					a.active.Set("s1")
				case "switch session", "reopen session":
					id := "s1"
					if navigation == "switch session" {
						id = "s2"
					}
					openSessionForReadTest(t, a, posts, reads, id)
					wantModel = "current-model"
				}
				replySessionRead(t, posts, old, status, remotewire.Options{Model: "old-model", Mode: "plan"})
				if opts := a.options.GetUntracked(); opts.Model != wantModel || a.optionsBusy.GetUntracked() || a.optionsErr.GetUntracked() != "" {
					t.Fatalf("old options published after %s: opts=%+v busy=%v err=%q", navigation, opts, a.optionsBusy.GetUntracked(), a.optionsErr.GetUntracked())
				}
			})
		}
	}
}

func startSearchOptionsSheet(t *testing.T, search bool) (*nsgotest.App, *mobileApp, <-chan pendingSessionRead) {
	t.Helper()
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	client, reads := newSessionReadServer(t)
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.client = client
		a.active.Set("s1")
		if search {
			return a.searchSheet()
		}
		return a.optionsSheet()
	}, nsgotest.Size(420, 740))
	t.Cleanup(client.close)
	if search {
		app.Post(a.openSearch)
		app.WaitFor("id:mobile-search-input", 5*time.Second)
	} else {
		app.Post(a.openOptions)
		app.WaitFor("id:mobile-options-sheet", 5*time.Second)
	}
	return app, a, reads
}

func TestMobileOptionsReadFailureRetryAndEmpty(t *testing.T) {
	app, a, reads := startSearchOptionsSheet(t, false)
	first := nextSessionRead(t, reads)
	app.WaitFor("text:正在读取模型列表…", 5*time.Second)
	first.reply <- sessionReadReply{status: http.StatusInternalServerError, body: map[string]string{"error": "model fixture failed"}}
	app.WaitFor("text:model fixture failed", 5*time.Second)
	if app.Exists("text:正在读取模型列表…") {
		t.Fatal("failed options still show the loading spinner")
	}
	app.Press("id:mobile-options-retry")
	empty := nextSessionRead(t, reads)
	app.WaitFor("text:正在读取模型列表…", 5*time.Second)
	empty.reply <- sessionReadReply{status: http.StatusOK, body: remotewire.Options{}}
	app.WaitFor("text:没有可用的会话选项", 5*time.Second)
	if app.Exists("text:正在读取模型列表…") || app.Exists("text:model fixture failed") {
		t.Fatal("empty successful options retained a loading/error state")
	}
	app.Post(func() { a.optionsOpen.Set(false); a.openOptions() })
	app.Settle()
	success := nextSessionRead(t, reads)
	success.reply <- sessionReadReply{status: http.StatusOK, body: remotewire.Options{
		Model: "fixture-model", Models: []remotewire.Model{{ID: "fixture-model", Name: "Fixture model"}},
	}}
	app.WaitFor("id:mobile-model-search", 5*time.Second)
	inputID := app.Find("id:mobile-model-search").ID
	app.Type("id:mobile-model-search", "Fixture")
	if input := app.Find("id:mobile-model-search"); input.ID != inputID || !input.Focused {
		t.Fatalf("model filter rebuilt or unfocused input: id=%v want=%v focused=%v", input.ID, inputID, input.Focused)
	}
	app.Post(func() { a.loadOptions("s1") })
	app.Settle()
	refresh := nextSessionRead(t, reads)
	refresh.reply <- sessionReadReply{status: http.StatusInternalServerError, body: map[string]string{"error": "cached model fixture failed"}}
	app.WaitFor("text:cached model fixture failed", 5*time.Second)
	if input := app.Find("id:mobile-model-search"); input.ID != inputID || !input.Focused || a.optionsQuery.GetUntracked() != "Fixture" {
		t.Fatalf("read status changed the model editor: id=%v want=%v focused=%v query=%q", input.ID, inputID, input.Focused, a.optionsQuery.GetUntracked())
	}
	app.Post(func() { a.loadOptions("s1") })
	app.Settle()
	updated := nextSessionRead(t, reads)
	updated.reply <- sessionReadReply{status: http.StatusOK, body: remotewire.Options{
		Model: "updated", Models: []remotewire.Model{{ID: "updated", Name: "Updated fixture"}},
	}}
	app.WaitFor("text:Updated fixture", 5*time.Second)
	if input := app.Find("id:mobile-model-search"); input.ID != inputID || !input.Focused || a.optionsQuery.GetUntracked() != "Fixture" {
		t.Fatalf("new options rebuilt the model editor: id=%v want=%v focused=%v query=%q", input.ID, inputID, input.Focused, a.optionsQuery.GetUntracked())
	}
}

func TestMobileSearchReadFailureRetryAndFocus(t *testing.T) {
	app, a, reads := startSearchOptionsSheet(t, true)
	app.Focus("id:mobile-search-input")
	inputID := app.Find("id:mobile-search-input").ID
	app.Type("id:mobile-search-input", "alpha")
	if input := app.Find("id:mobile-search-input"); input.ID != inputID || !input.Focused {
		t.Fatalf("typing rebuilt or unfocused search input: id=%v want=%v focused=%v", input.ID, inputID, input.Focused)
	}
	app.Advance(320 * time.Millisecond)
	first := nextSessionRead(t, reads)
	first.reply <- sessionReadReply{status: http.StatusOK, body: searchReadHits("alpha result")}
	app.WaitFor("id:mobile-hit", 5*time.Second)
	app.Clear("id:mobile-search-input")
	app.Type("id:mobile-search-input", "beta")
	if app.Exists("id:mobile-hit") {
		t.Fatal("new query displays the previous query's hits")
	}
	app.Advance(320 * time.Millisecond)
	failed := nextSessionRead(t, reads)
	failed.reply <- sessionReadReply{status: http.StatusInternalServerError, body: map[string]string{"error": "search fixture failed"}}
	app.WaitFor("text:search fixture failed", 5*time.Second)
	if app.Exists("text:正在搜索消息…") {
		t.Fatal("failed search still shows a loading spinner")
	}
	app.Press("id:mobile-search-retry")
	app.Advance(320 * time.Millisecond)
	retry := nextSessionRead(t, reads)
	retry.reply <- sessionReadReply{status: http.StatusOK, body: searchReadHits("beta result")}
	app.WaitFor("id:mobile-hit", 5*time.Second)
	if hits := a.hits.GetUntracked(); len(hits) != 1 || hits[0].Title != "beta result" || a.hitsQuery != "beta" {
		t.Fatalf("retry did not publish the current query: hits=%v query=%q", hits, a.hitsQuery)
	}
	app.Clear("id:mobile-search-input")
	app.Type("id:mobile-search-input", "empty")
	app.Advance(320 * time.Millisecond)
	empty := nextSessionRead(t, reads)
	empty.reply <- sessionReadReply{status: http.StatusOK, body: searchReadHits("")}
	app.WaitFor("text:没有匹配的内容", 5*time.Second)
	if input := app.Find("id:mobile-search-input"); input.ID != inputID || !input.Focused {
		t.Fatalf("result updates rebuilt or unfocused search input: id=%v want=%v focused=%v", input.ID, inputID, input.Focused)
	}
}
