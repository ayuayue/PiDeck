//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func securitySaveFixture(t *testing.T) (*app, func() func()) {
	t.Helper()
	h, posts := editorIOTestHost(t)
	cx := h.cx
	st, err := newStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	st.edit(func(c *config) { c.SecurityLevel = "standard" })
	path := writeSecurityPolicyFile(st.dir, "standard")
	if path == "" {
		t.Fatal("could not prepare the previous security policy")
	}
	previousPath := securityPolicyPath
	securityPolicyPath = path
	t.Cleanup(func() { securityPolicyPath = previousPath })
	a := &app{cx: cx, lifetime: cx.Context(), st: st, cfg: st.config(), dataDir: st.dir,
		settingsRev: core.NewSignal(cx, 0), toaster: ui.NewToaster(cx)}
	t.Cleanup(func() { securityPolicyWrites.Wait(); configWrites.Wait() })
	return a, posts
}

func readSavedSecurityLevel(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var policy securityPolicy
	if err := json.Unmarshal(raw, &policy); err != nil {
		t.Fatal(err)
	}
	return policy.DefaultLevelID
}

func TestSecurityLevelWaitsForBackgroundSave(t *testing.T) {
	a, posts := securitySaveFixture(t)
	gate := make(chan struct{})
	var release sync.Once
	t.Cleanup(func() { release.Do(func() { close(gate) }) })
	a.securityWriteTail = gate
	a.setSecurityLevel("strict")
	path := filepath.Join(a.dataDir, securityPolicyFile)
	if a.cfg.SecurityLevel != "standard" || readSavedSecurityLevel(t, path) != "standard" {
		t.Fatal("security change wrote the policy or published its level before the background result")
	}
	release.Do(func() { close(gate) })
	publish := posts()
	securityPolicyWrites.Wait()
	if readSavedSecurityLevel(t, path) != "strict" || a.st.config().SecurityLevel != "strict" {
		t.Fatal("accepted security change did not finish its policy and config before UI publication")
	}
	publish()
	if a.cfg.SecurityLevel != "strict" || securityPolicyPath != path {
		t.Fatalf("completed security change was not published: level=%q path=%q", a.cfg.SecurityLevel, securityPolicyPath)
	}
}

func TestSecurityLevelChangesPreserveOrder(t *testing.T) {
	a, posts := securitySaveFixture(t)
	gate := make(chan struct{})
	var release sync.Once
	t.Cleanup(func() { release.Do(func() { close(gate) }) })
	a.securityWriteTail = gate
	a.setSecurityLevel("strict")
	a.setSecurityLevel("off")
	release.Do(func() { close(gate) })
	first, last := posts(), posts()
	securityPolicyWrites.Wait()
	if got := readSavedSecurityLevel(t, filepath.Join(a.dataDir, securityPolicyFile)); got != "off" || a.st.config().SecurityLevel != "off" {
		t.Fatalf("later security choice was overwritten: policy=%q config=%q", got, a.st.config().SecurityLevel)
	}
	first()
	if a.cfg.SecurityLevel != "strict" {
		t.Fatalf("first confirmed choice was not published in order: %q", a.cfg.SecurityLevel)
	}
	last()
	if a.cfg.SecurityLevel != "off" {
		t.Fatalf("last confirmed choice was not published: %q", a.cfg.SecurityLevel)
	}
}

func TestSecurityLevelFailureKeepsPreviousAndAllowsRetry(t *testing.T) {
	a, posts := securitySaveFixture(t)
	oldPath := securityPolicyPath
	blocked := filepath.Join(t.TempDir(), "not-a-directory")
	if err := os.WriteFile(blocked, []byte("occupied"), 0o600); err != nil {
		t.Fatal(err)
	}
	a.dataDir = blocked
	a.setSecurityLevel("strict")
	posts()()
	// The error toast posts its lifetime-owned timer before the next save.
	posts()()
	securityPolicyWrites.Wait()
	if a.cfg.SecurityLevel != "standard" || a.st.config().SecurityLevel != "standard" || securityPolicyPath != oldPath || readSavedSecurityLevel(t, oldPath) != "standard" {
		t.Fatal("failed policy write changed the previously confirmed security level")
	}
	a.dataDir = a.st.dir
	a.setSecurityLevel("strict")
	posts()()
	securityPolicyWrites.Wait()
	if got := readSavedSecurityLevel(t, oldPath); a.cfg.SecurityLevel != "strict" || got != "strict" {
		t.Fatalf("a failed policy write blocked a later valid choice: ui=%q policy=%q config=%q", a.cfg.SecurityLevel, got, a.st.config().SecurityLevel)
	}
}

func TestSecurityLevelDisposedRootFinishesAcceptedWrite(t *testing.T) {
	a, posts := securitySaveFixture(t)
	a.setSecurityLevel("strict")
	publish := posts()
	a.cx.Dispose()
	securityPolicyWrites.Wait()
	publish()
	if a.cfg.SecurityLevel != "standard" || readSavedSecurityLevel(t, filepath.Join(a.dataDir, securityPolicyFile)) != "strict" || a.st.config().SecurityLevel != "strict" {
		t.Fatal("disposed root either accepted a late UI result or lost its accepted policy/config write")
	}
}

func TestSecurityLevelRejectsUnknownChoice(t *testing.T) {
	a, _ := securitySaveFixture(t)
	a.setSecurityLevel("unknown")
	if a.securityWriteTail != nil || a.cfg.SecurityLevel != "standard" || readSavedSecurityLevel(t, securityPolicyPath) != "standard" {
		t.Fatal("unknown choice scheduled or changed a security policy")
	}
}

func TestSecurityLevelSaveDoesNotBlockGraph(t *testing.T) {
	st, err := newStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	st.edit(func(c *config) { c.SecurityLevel = "standard" })
	path := writeSecurityPolicyFile(st.dir, "standard")
	previousPath := securityPolicyPath
	securityPolicyPath = path
	t.Cleanup(func() { securityPolicyPath = previousPath })
	gate := make(chan struct{})
	var release sync.Once
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, lifetime: cx.Context(), st: st, cfg: st.config(), dataDir: st.dir, securityWriteTail: gate,
			settingsRev: core.NewSignal(cx, 0), toaster: ui.NewToaster(cx)}
		return core.View{Style: ui.FillRest, Children: []core.Node{
			ui.Button{Text: "Choose strict", TestID: "security-save-choice", OnPress: func() { a.setSecurityLevel("strict") }},
			core.Text{TestID: "security-save-current", ContentFunc: func() string { a.settingsTick(); return a.securityLevelID() }},
		}}
	}, nsgotest.Size(420, 240))
	t.Cleanup(func() { release.Do(func() { close(gate) }); securityPolicyWrites.Wait() })
	screen.Press("id:security-save-choice")
	if got := screen.Find("id:security-save-current").Text; got != "standard" || readSavedSecurityLevel(t, path) != "standard" {
		t.Fatalf("blocked predecessor did not leave a responsive confirmed UI: %q", got)
	}
	release.Do(func() { close(gate) })
	screen.WaitUntil(5*time.Second, func() bool { return screen.Find("id:security-save-current").Text == "strict" })
	securityPolicyWrites.Wait()
	if st.config().SecurityLevel != "strict" || readSavedSecurityLevel(t, path) != "strict" {
		t.Fatal("confirmed graph choice did not persist")
	}
}
