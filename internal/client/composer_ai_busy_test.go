package client

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

// One local HTTP response stays pending while the test uses the real composer.
// Other reads remain available so navigating does not depend on the held task.
func newComposerBusyApp(t *testing.T, gatePath string, status int) (*nsgotest.App, *mobileApp, func(), func(), func(string) int) {
	t.Helper()
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	started, releaseCh := make(chan struct{}, 1), make(chan struct{})
	var once sync.Once
	release := func() { once.Do(func() { close(releaseCh) }) }
	var mu sync.Mutex
	requests := map[string]int{}
	snapshot := remotewire.Snapshot{Projects: []remotewire.Project{{Path: "/tmp/project", Sessions: []remotewire.Session{
		{ID: "s1", Title: "Source", Mode: modePlan}, {ID: "s2", Title: "Current", Mode: modeGoal},
	}}}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		requests[r.URL.Path]++
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == gatePath {
			select {
			case started <- struct{}{}:
			default:
			}
			select {
			case <-releaseCh:
			case <-r.Context().Done():
				return
			}
			if status != http.StatusOK {
				w.WriteHeader(status)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": "fixture task failed"})
				return
			}
		}
		switch {
		case strings.HasSuffix(r.URL.Path, "/tools"):
			_ = json.NewEncoder(w).Encode(map[string]string{"text": "model result"})
		case strings.HasSuffix(r.URL.Path, "/image"):
			_ = json.NewEncoder(w).Encode(remotewire.Pictures{Images: []remotewire.Picture{{Mime: "image/png", Data: testPixel}}})
		case strings.HasSuffix(r.URL.Path, "/mode"):
			_ = json.NewEncoder(w).Encode(map[string]string{"mode": ""})
		case strings.HasSuffix(r.URL.Path, "/options"):
			_ = json.NewEncoder(w).Encode(remotewire.Options{Mode: modeGoal, Tools: []string{"prompt", "predict"}})
		case r.URL.Path == "/api/state":
			_ = json.NewEncoder(w).Encode(snapshot)
		default:
			_ = json.NewEncoder(w).Encode(remotewire.Transcript{ID: "s2"})
		}
	}))
	t.Cleanup(srv.Close)
	var a *mobileApp
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.client = &remoteClient{base: srv.URL, http: srv.Client()}
		a.state.Set(snapshot)
		a.active.Set("s1")
		a.draft.Set("original")
		a.mode.Set(modePlan)
		a.options.Set(remotewire.Options{Tools: []string{"prompt", "predict"}})
		return core.View{Style: ui.FillRest, Children: []core.Node{
			core.View{Style: core.Style{FlexGrow: 1}}, a.composer(cx), a.composerPlusSheet(),
		}}
	}, nsgotest.Size(390, 800))
	t.Cleanup(release)
	wait := func() { screen.WaitUntil(5*time.Second, func() bool { return len(started) > 0 }) }
	count := func(path string) int {
		mu.Lock()
		defer mu.Unlock()
		return requests[path]
	}
	return screen, a, wait, release, count
}

func TestMobileStopShowsProgressUntilReply(t *testing.T) {
	const path = "/api/sessions/s1/stop"
	screen, a, wait, release, count := newComposerBusyApp(t, path, http.StatusBadRequest)
	screen.Post(func() { a.running.Set(true) })
	screen.WaitFor("id:mobile-stop", 5*time.Second)
	screen.Press("id:mobile-stop")
	wait()
	feedback := screen.WaitFor("id:mobile-composer-busy", 5*time.Second)
	if feedback.Props.Label != "正在停止这一轮…" || screen.Enabled("id:mobile-stop") {
		t.Fatal("pending stop must show progress and disable the stop button")
	}
	screen.Post(a.stopTurn)
	screen.Type("id:mobile-draft", " edited")
	release()
	screen.WaitForGone("id:mobile-composer-busy", 5*time.Second)
	if count(path) != 1 || a.sendErr.GetUntracked() != "fixture task failed" || a.draft.GetUntracked() != "original edited" || !screen.Enabled("id:mobile-stop") {
		t.Fatal("failed stop must retain the draft, report the failure and allow a retry")
	}
}

func TestMobileComposerTaskBusyFeedback(t *testing.T) {
	for _, task := range []struct {
		tool, entry, label, path string
	}{
		{"prompt", "mobile-enhance", "正在增强草稿…", "/api/sessions/s1/tools"},
		{"predict", "mobile-predict", "正在续写草稿…", "/api/sessions/s1/tools"},
		{"image", "mobile-imagegen", "正在生成图片…", "/api/sessions/s1/image"},
	} {
		for _, status := range []int{http.StatusOK, http.StatusBadRequest} {
			t.Run(task.tool+"/"+http.StatusText(status), func(t *testing.T) {
				screen, a, wait, release, count := newComposerBusyApp(t, task.path, status)
				screen.Press("id:mobile-plus")
				screen.WaitFor("id:"+task.entry, 5*time.Second)
				screen.Press("id:" + task.entry)
				wait()
				screen.Advance(300 * time.Millisecond)
				screen.WaitForGone("id:mobile-plus-sheet", 5*time.Second)
				if len(screen.Query("id:mobile-composer-busy")) != 1 {
					t.Fatal("closing the menu hid the running task from the composer")
				}
				feedback := screen.Find("id:mobile-composer-busy")
				if feedback.Props.Label != task.label || feedback.Props.Role != core.RoleStatus {
					t.Fatalf("task feedback = label %q role %v; want %q status", feedback.Props.Label, feedback.Props.Role, task.label)
				}
				if !screen.Enabled("id:mobile-draft") || !screen.Enabled("id:mobile-send") || screen.Enabled("id:mobile-mode") {
					t.Fatal("busy composer must allow editing and ordinary sends, and disable mode changes")
				}
				screen.Type("id:mobile-draft", " edited")
				screen.Press("id:mobile-plus")
				screen.WaitFor("id:"+task.entry, 5*time.Second)
				for _, entry := range []string{"mobile-enhance", "mobile-predict", "mobile-imagegen", "mobile-mode-plan", "mobile-mode-goal"} {
					if screen.Enabled("id:" + entry) {
						t.Fatalf("%s stayed enabled while %s was running", entry, task.tool)
					}
				}
				if !screen.Find("id:"+task.entry).Props.Busy || !screen.Enabled("id:mobile-mention") {
					t.Fatal("menu must mark the running action busy and leave file mentions available")
				}
				// Invoke the actions as well as their controls: a stale callback
				// must obey the same single-task gate as the visible menu.
				screen.Post(func() {
					a.runDraftTool("prompt")
					a.runDraftTool("predict")
					a.drawImage()
					a.chooseMode(modeGoal)
				})
				screen.Settle()
				release()
				screen.WaitUntil(5*time.Second, func() bool { return a.aiBusy.GetUntracked() == "" })
				screen.WaitForGone("id:mobile-composer-busy", 5*time.Second)
				if got := a.draft.GetUntracked(); got != "original edited" {
					t.Fatalf("completion overwrote the edited draft: %q", got)
				}
				toolsWant, imagesWant := 1, 0
				if task.tool == "image" {
					toolsWant, imagesWant = 0, 1
				}
				if count("/api/sessions/s1/tools") != toolsWant || count("/api/sessions/s1/image") != imagesWant || count("/api/sessions/s1/mode") != 0 {
					t.Fatal("busy action entries issued an additional task or mode change")
				}
				if status != http.StatusOK {
					if a.sendErr.GetUntracked() != "fixture task failed" || len(a.pending.GetUntracked()) != 0 || a.draftChange.GetUntracked() != nil {
						t.Fatal("failed task did not preserve the draft and report its error")
					}
				} else if task.tool == "image" {
					if len(a.pending.GetUntracked()) != 1 {
						t.Fatal("successful image was not attached")
					}
				} else {
					change := a.draftChange.GetUntracked()
					want := "model result"
					if task.tool == "predict" {
						want = "original model result"
					}
					if change == nil || change.Applied || change.After != want {
						t.Fatalf("draft conflict did not retain the unapplied result: %+v", change)
					}
					screen.Press("id:draft-change-apply")
					screen.Press("id:draft-change-undo")
					if a.draft.GetUntracked() != "original edited" {
						t.Fatal("apply/undo did not restore the concurrent draft")
					}
				}
				screen.Advance(300 * time.Millisecond)
				screen.Press("id:mobile-plus")
				screen.WaitFor("id:"+task.entry, 5*time.Second)
				if !screen.Enabled("id:"+task.entry) || screen.Find("id:"+task.entry).Props.Busy {
					t.Fatal("completion did not restore the action entry")
				}
			})
		}
	}
}

func TestMobileComposerImageModeBusySend(t *testing.T) {
	for _, phase := range []string{"image", "mode"} {
		t.Run(phase, func(t *testing.T) {
			screen, a, wait, release, count := newComposerBusyApp(t, "/api/sessions/s1/"+phase, http.StatusOK)
			screen.Post(func() { a.mode.Set(modeImage) })
			screen.Settle()
			screen.Press("id:mobile-send")
			wait()
			screen.WaitFor("id:mobile-composer-busy", 5*time.Second)
			// Slash commands and attachment-only messages still use the normal
			// prompt path; only sends that would start another image are blocked.
			screen.Clear("id:mobile-draft")
			screen.Type("id:mobile-draft", "/status")
			if !screen.Enabled("id:mobile-send") {
				t.Fatal("image task blocked an ordinary slash command")
			}
			screen.Clear("id:mobile-draft")
			if phase == "mode" {
				// The model has answered, but its image-mode reset is pending.
				if !screen.Enabled("id:mobile-send") {
					t.Fatal("image task blocked an attachment-only send")
				}
				screen.Type("id:mobile-draft", "next draft")
			} else {
				screen.Type("id:mobile-draft", "original")
			}
			if screen.Enabled("id:mobile-send") {
				t.Fatal("image-mode send stayed enabled during an in-flight image task")
			}
			screen.Post(func() {
				a.sendMessage()
				a.drawImage()
				a.runDraftTool("prompt")
				a.runDraftTool("predict")
			})
			screen.Settle()
			release()
			screen.WaitUntil(5*time.Second, func() bool { return a.aiBusy.GetUntracked() == "" })
			if count("/api/sessions/s1/image") != 1 || count("/api/sessions/s1/tools") != 0 || count("/api/sessions/s1/mode") != 1 {
				t.Fatal("repeated image-mode actions bypassed the single-task gate")
			}
			if a.mode.GetUntracked() != "" || len(a.pending.GetUntracked()) != 1 {
				t.Fatal("image task did not finish and leave image mode")
			}
			if phase == "mode" && a.draft.GetUntracked() != "next draft" {
				t.Fatal("mode reset replaced the draft typed while it was pending")
			}
			screen.WaitForGone("id:mobile-composer-busy", 5*time.Second)
			if !screen.Enabled("id:mobile-send") {
				t.Fatal("send was not restored after image mode ended")
			}
		})
	}
}

func TestMobileComposerTaskBusyKeepsResultOwnership(t *testing.T) {
	for _, task := range []string{"prompt", "predict", "image"} {
		for _, status := range []int{http.StatusOK, http.StatusBadRequest} {
			for _, scenario := range []string{"switch", "reconnect"} {
				t.Run(task+"/"+http.StatusText(status)+"/"+scenario, func(t *testing.T) {
					path := "/api/sessions/s1/tools"
					if task == "image" {
						path = "/api/sessions/s1/image"
					}
					screen, a, wait, release, _ := newComposerBusyApp(t, path, status)
					screen.Post(func() {
						if task == "image" {
							a.drawImage()
						} else {
							a.runDraftTool(task)
						}
					})
					screen.Settle()
					wait()
					screen.Post(func() {
						moveComposerVisit(a, scenario)
						a.draft.Set("current draft")
						a.sendErr.Set("current notice")
					})
					screen.Settle()
					release()
					screen.WaitUntil(5*time.Second, func() bool { return a.aiBusy.GetUntracked() == "" })
					if a.draft.GetUntracked() != "current draft" || a.sendErr.GetUntracked() != "current notice" || len(a.pending.GetUntracked()) != 0 {
						t.Fatal("old task changed the current connection/session composer")
					}
					change := a.draftChange.GetUntracked()
					if status == http.StatusOK && task != "image" && scenario == "switch" {
						if change == nil || change.Applied || a.draftChangeOwner != "s1" || len(screen.Query("id:draft-change-apply")) != 0 {
							t.Fatal("draft result was not retained exclusively for its original session")
						}
					} else if change != nil {
						t.Fatal("failed or previous-connection task published a draft change")
					}
					screen.WaitForGone("id:mobile-composer-busy", 5*time.Second)
				})
			}
		}
	}
}
