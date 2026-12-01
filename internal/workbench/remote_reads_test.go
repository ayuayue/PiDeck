//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

// remoteReadsFixture is an app whose UI thread is the test goroutine: a
// handler runs on its own goroutine and serve runs its posts until it ends.
func remoteReadsFixture(t *testing.T) (*app, func(func())) {
	t.Helper()
	posts := make(chan func(), 16)
	cx := core.NewRoot(core.RootOptions{CheckCommits: true, Post: func(fn func()) { posts <- fn }})
	t.Cleanup(cx.Dispose)
	a := &app{cx: cx, st: &store{dir: t.TempDir()}, toaster: ui.NewToaster(cx),
		plugins: core.NewSignalFunc(cx, []plugin(nil), nil), byID: map[string]*session{},
		workspaces: core.NewSignalFunc(cx, []*workspace{}, nil)}
	serve := func(handler func()) {
		t.Helper()
		done := make(chan struct{})
		go func() {
			defer close(done)
			handler()
		}()
		deadline := time.After(5 * time.Second)
		for {
			select {
			case fn := <-posts:
				fn()
			case <-done:
				return
			case <-deadline:
				t.Fatal("remote handler did not finish within 5 seconds")
			}
		}
	}
	return a, serve
}

func TestRemoteAgentsListFilesAndPlugins(t *testing.T) {
	a, serve := remoteReadsFixture(t)
	if err := a.saveCustomAgents([]agentPersona{{ID: "custom", Name: "Custom", Prompt: "Custom instructions"}}); err != nil {
		t.Fatal(err)
	}
	var p plugin
	p.ID, p.Name = "kit", "Kit"
	p.Contributes.Agents = []agentPersona{{ID: "helper", Name: "Helper", Prompt: "Plugin instructions"}}
	a.plugins.Set([]plugin{p})
	h := &remoteHost{app: a}
	rec := httptest.NewRecorder()
	serve(func() { h.handleAgents(rec, httptest.NewRequest(http.MethodGet, "/api/agents", nil)) })
	if rec.Code != http.StatusOK {
		t.Fatalf("agents = %d: %s", rec.Code, rec.Body.String())
	}
	var got remotewire.Agents
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, agent := range got.Agents {
		ids = append(ids, agent.ID)
	}
	want := []string{}
	for _, agent := range a.agentList() {
		want = append(want, agent.ID)
	}
	if !reflect.DeepEqual(ids, want) || !strings.Contains(strings.Join(ids, ","), "custom") ||
		!strings.Contains(strings.Join(ids, ","), "kit:helper") {
		t.Fatalf("remote agents = %v, want the desktop's list %v with the file and plugin agents", ids, want)
	}
}

func TestMergeAgentsKeepsFilesFirst(t *testing.T) {
	files := []agentPersona{{ID: "a", Name: "file a"}, {ID: "b", Name: "file b"}}
	plugins := []agentPersona{{ID: "b", Name: "plugin b"}, {ID: "c", Name: "plugin c"}, {ID: "c", Name: "again"}}
	got := mergeAgents(files, plugins)
	var names []string
	for _, p := range got {
		names = append(names, p.Name)
	}
	if !reflect.DeepEqual(names, []string{"file a", "file b", "plugin c"}) {
		t.Fatalf("merged = %v", names)
	}
	got[0].Name = "changed"
	if files[0].Name != "file a" {
		t.Fatal("merge shared the files' slice")
	}
	if p := agentIn(got, "c"); p == nil || p.Name != "plugin c" {
		t.Fatalf("agentIn(c) = %+v", p)
	}
	if agentIn(got, "") != nil || agentIn(got, "gone") != nil {
		t.Fatal("agentIn found an agent that is not there")
	}
}

func TestRemoteBackendReadsPresetsOffUI(t *testing.T) {
	a, serve := remoteReadsFixture(t)
	s := a.makeSession(sessionMeta{ID: "s1"}, target{})
	a.byID[s.ID] = s
	dir := a.acpDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	raw := `[{"id":"mine","name":"Mine","command":"mine-agent"}]`
	if err := os.WriteFile(filepath.Join(dir, "presets.json"), []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	h := &remoteHost{app: a}
	call := func(body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/api/sessions/s1/backend", strings.NewReader(body))
		serve(func() { h.sessionBackend(rec, req, s.ID) })
		return rec
	}
	if rec := call(`{"backend":"acp","preset":"nope"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown preset = %d: %s", rec.Code, rec.Body.String())
	}
	rec := call(`{"backend":"acp","preset":"mine"}`)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"name":"Mine"`) || s.backend != "acp" || s.acpPreset != "mine" {
		t.Fatalf("custom preset = %d: %s backend=%q preset=%q", rec.Code, rec.Body.String(), s.backend, s.acpPreset)
	}
	s.turns.Set([]turn{{ID: "t1"}})
	if rec := call(`{"backend":"acp","preset":"mine"}`); rec.Code != http.StatusBadRequest ||
		!strings.Contains(rec.Body.String(), "新建会话") {
		t.Fatalf("started session = %d: %s, want the locked-backend error before the preset", rec.Code, rec.Body.String())
	}
}

func TestToolModelFrom(t *testing.T) {
	providers := []providerConfig{{ID: "p", Models: []modelConfig{{ID: "m1"}, {ID: "m2"}}}}
	for _, tc := range []struct {
		name string
		cfg  toolModelCfg
		want string
		err  string
	}{
		{"unset", toolModelCfg{}, "", "这个工具还没有配置模型"},
		{"chosen", toolModelCfg{Provider: "p", Model: "m2"}, "m2", ""},
		{"first-model", toolModelCfg{Provider: "p"}, "m1", ""},
		{"missing-model", toolModelCfg{Provider: "p", Model: "gone"}, "", "所选的模型不在这个供应商里"},
		{"missing-provider", toolModelCfg{Provider: "gone"}, "", "找不到所选的供应商"},
	} {
		_, m, err := toolModelFrom(tc.cfg, providers)
		gotErr := ""
		if err != nil {
			gotErr = err.Error()
		}
		if m.ID != tc.want || gotErr != tc.err {
			t.Errorf("%s: model=%q err=%q, want %q %q", tc.name, m.ID, gotErr, tc.want, tc.err)
		}
	}
}

// The composer's picture mode reads models.json on a worker: the hint and
// the missing-provider failure arrive through Post.
func TestComposerImageProviderReadOnWorker(t *testing.T) {
	a, _, posts := newFileDropFixture(t)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	a.aiBusy = core.NewSignal(a.cx, "")
	s := a.byID["drop-target"]
	s.agentMode = core.NewSignal(a.cx, modeNormal)
	s.modeOpen = core.NewSignal(a.cx, false)
	s.goalPaused = core.NewSignal(a.cx, false)
	s.uiSeq = core.NewSignal(a.cx, 0)
	a.cfg.ImageModel = "local-fixture"

	a.toggleImageMode(s)
	if got := len(a.diagEvents); got != 0 {
		t.Fatalf("toggling picture mode toasted %v before models.json was read", a.diagEvents)
	}
	applyFileDrop(t, posts)
	if len(a.diagEvents) != 1 || !strings.Contains(a.diagEvents[0].Text, "还没有生图供应商") {
		t.Fatalf("hint after read = %v, want the missing provider", a.diagEvents)
	}

	a.generateComposerImage(s, "a cat")
	if a.aiBusy.GetUntracked() != "image" {
		t.Fatal("generation did not hold the busy state while the worker reads models.json")
	}
	deadline := time.After(5 * time.Second)
	for a.aiBusy.GetUntracked() != "" {
		select {
		case fn := <-posts:
			fn()
		case <-deadline:
			t.Fatal("image worker did not finish within 5 seconds")
		}
	}
	if s.draft.GetUntracked() != "a cat" {
		t.Fatalf("missing provider: busy=%q draft=%q, want idle and the prompt back", a.aiBusy.GetUntracked(), s.draft.GetUntracked())
	}
	a.generateComposerImage(s, "another cat")
	s.draft.Set("new draft")
	deadline = time.After(5 * time.Second)
	for a.aiBusy.GetUntracked() != "" {
		select {
		case fn := <-posts:
			fn()
		case <-deadline:
			t.Fatal("second image worker did not finish within 5 seconds")
		}
	}
	if s.draft.GetUntracked() != "new draft" {
		t.Fatalf("image failure replaced the new draft: %q", s.draft.GetUntracked())
	}
}

func TestComposerImageProvidersRefreshKeepsModelInput(t *testing.T) {
	cfgDir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", cfgDir)
	write := func(id string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(cfgDir, "models.json"), []byte(`{"providers":{"`+id+`":{"baseUrl":"http://127.0.0.1:1"}}}`), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("first")
	var a *app
	var providers *core.Resource[[]providerConfig]
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, imageProvider: core.NewSignal(cx, ""), imageModel: core.NewSignal(cx, ""),
			imageSize: core.NewSignal(cx, "1024x1024")}
		s := &session{imageOpen2: core.NewSignal(cx, false)}
		providers = providerChoices(cx, func() bool { return true })
		return core.View{Style: core.Style{FlexGrow: 1, JustifyContent: core.JustifyEnd}, Children: []core.Node{a.composerImageMenu(s, providers)}}
	}, nsgotest.Size(720, 640))
	screen.Press("id:image-options")
	screen.WaitFor(`role:dialog >> text:"first"`, 5*time.Second)
	screen.Type("id:image-model", "keep-")
	before := screen.Find("id:image-model").ID
	write("second")
	screen.Post(providers.Refetch)
	screen.WaitFor(`role:dialog >> text:"second"`, 5*time.Second)
	if !screen.Find("id:image-model").Focused {
		t.Fatal("provider refresh moved focus out of the model input")
	}
	screen.Type("id:image-model", "typing")
	field := screen.Find("id:image-model")
	if field.ID != before || field.Text != "keep-typing" {
		t.Fatalf("provider refresh replaced model input: id=%v want=%v text=%q", field.ID, before, field.Text)
	}
	if nsgotest.Target() != "" {
		screen.Screenshot("ui-audit/composer-image-providers")
	}
}
