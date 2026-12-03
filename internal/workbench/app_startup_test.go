//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestPrepareAppStoreUsesPiSessionDirectory(t *testing.T) {
	dataDir := t.TempDir()
	project := t.TempDir()
	sessionsDir := filepath.Join(t.TempDir(), "pi-sessions")
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", sessionsDir)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	sessionPath := writeSession(t, filepath.Join(sessionsDir, encodeCwd(project)), "shared.jsonl", piSessionFile("shared", project))

	prepared := prepareAppStore(dataDir)
	if prepared.err != nil {
		t.Fatal(prepared.err)
	}
	if pathKey(prepared.store.dir) != pathKey(dataDir) || pathKey(prepared.store.sessions) != pathKey(sessionsDir) {
		t.Fatalf("app/session directories = %q/%q, want %q/%q", prepared.store.dir, prepared.store.sessions, dataDir, sessionsDir)
	}
	metas := prepared.store.scanSessions(nil)
	if len(metas) != 1 || pathKey(metas[0].File) != pathKey(sessionPath) {
		t.Fatalf("scanned sessions = %+v, want the session already in pi's directory", metas)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "sessions")); !os.IsNotExist(err) {
		t.Fatalf("PiDeck created a private session directory: %v", err)
	}
}

func TestAppStoreWaitsForBackgroundPublication(t *testing.T) {
	for _, kind := range []string{"existing", "missing", "invalid-config", "directory-error"} {
		t.Run(kind, func(t *testing.T) {
			t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
			dir := filepath.Join(t.TempDir(), "app-data")
			switch kind {
			case "existing":
				st, err := newStore(dir)
				if err != nil {
					t.Fatal(err)
				}
				st.edit(func(c *config) { c.Theme = "dark"; c.Titles["saved"] = "Stored title" })
			case "invalid-config":
				if err := os.MkdirAll(dir, 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte("not json"), 0o600); err != nil {
					t.Fatal(err)
				}
			case "directory-error":
				if err := os.WriteFile(dir, []byte("not a directory"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			h, next := editorIOTestHost(t)
			var result *appStoreResult
			loadAppStore(h.cx, dir, func(prepared *appStoreResult) { result = prepared })
			if result != nil {
				t.Fatal("store initialization completed on the graph before its background publication")
			}
			publish := next()
			if result != nil {
				t.Fatal("store worker changed the graph before Post")
			}
			publish()
			if result == nil || result.dir != dir {
				t.Fatal("prepared store lost its data-directory identity")
			}
			if kind == "directory-error" {
				if result.err == nil || result.store != nil {
					t.Error("directory failure was not published")
				}
				return
			}
			if result.err != nil || result.store == nil {
				t.Fatalf("store preparation failed: %v", result.err)
			}
			cfg := result.store.config()
			if kind == "existing" {
				if cfg.Theme != "dark" || cfg.Titles["saved"] != "Stored title" {
					t.Error("prepared store lost persisted settings")
				}
			} else if cfg.Theme != "system" || cfg.Titles == nil {
				t.Error("missing or invalid config did not preserve store defaults")
			}
		})
	}
}

func TestRootBuildsAfterStorePreparation(t *testing.T) {
	home, _, _, _ := startupSessionHome(t)
	fakeProviders(t)
	var synchronous bool
	var appScope *core.Scope
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		appScope = cx.Child()
		previous := exitStore.Load()
		node := Root(appScope)
		synchronous = exitStore.Load() != previous
		return node
	}, nsgotest.Size(1100, 760))
	t.Cleanup(func() {
		// The native test host outlives this case; close the app's own
		// scope and its journal before removing the temporary data directory.
		done := make(chan struct{})
		screen.Post(func() { appScope.Dispose(); close(done) })
		screen.WaitUntil(5*time.Second, func() bool {
			select {
			case <-done:
				return true
			default:
				return false
			}
		})
		configWrites.Wait()
		sessionDraftWrites.Wait()
	})
	if synchronous {
		t.Fatal("Root created app state before publishing the prepared store")
	}
	screen.WaitFor("id:composer", 5*time.Second)
	opened := exitStore.Load()
	if opened == nil || opened.dir != home || opened.config().Titles["stored"] != "Custom title" {
		t.Fatal("Root did not use its prepared store and persisted configuration")
	}
	screen.Resize(1100, 700)
	if exitStore.Load() != opened {
		t.Error("window changes reopened the store or reconstructed the app")
	}
}

func TestAppStoreIgnoresDisposedRoot(t *testing.T) {
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	h, next := editorIOTestHost(t)
	var result *appStoreResult
	loadAppStore(h.cx, t.TempDir(), func(prepared *appStoreResult) { result = prepared })
	publish := next()
	h.cx.Dispose()
	publish()
	if result != nil {
		t.Error("store result was published into a disposed graph")
	}
}
