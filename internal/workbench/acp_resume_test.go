//go:build !js && !android && !ios

package workbench

// Checks that opening an archived ACP session reattaches its agent, and
// that an agent which never advertised session/load is not asked for one:
// the tab becomes ready on its own instead of waiting out the load timeout.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestACPSessionResumesWhenOpened(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	home, project := t.TempDir(), t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	t.Setenv("PIDECK_FAKE_ACP", "1")
	t.Setenv("PIDECK_FAKE_ACP_UI", "1")
	t.Cleanup(closeAllACP)
	dir := filepath.Join(home, "acp")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	preset, err := json.Marshal(map[string]any{"presets": []map[string]any{{
		"id": "fake", "name": "Fake Agent", "command": os.Args[0], "args": []string{"-test.run=TestFakeACPAgent"},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "fake.json"), preset, 0o644); err != nil {
		t.Fatal(err)
	}
	archDir := filepath.Join(home, "acp-sessions")
	if err := os.MkdirAll(archDir, 0o755); err != nil {
		t.Fatal(err)
	}
	arch, err := json.Marshal(map[string]any{"id": "acp-hist", "preset": "fake", "acpSessionId": "s1",
		"title": "历史对话", "cwd": project, "updated": time.Now().UTC(), "turns": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(archDir, archiveName("acp-hist")), arch, 0o644); err != nil {
		t.Fatal(err)
	}
	cfg, err := json.Marshal(config{Version: configVersion, Theme: "light", SidebarOpen: true, ScanPi: false,
		Workspaces:      []workspaceCfg{{Path: project, Name: "P", Expanded: true}},
		TrustedProjects: []string{trustKey(&workspace{Path: filepath.Clean(project)})}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), cfg, 0o600); err != nil {
		t.Fatal(err)
	}
	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = newApp(cx)
		return built.view()
	}, nsgotest.Size(1200, 800))
	t.Cleanup(built.closeDiag)
	screen.WaitFor("id:session-row", 10*time.Second)
	screen.Press("id:session-row")
	var s *session
	screen.WaitUntil(20*time.Second, func() bool {
		screen.Settle()
		s = built.byID["acp-hist"]
		return s != nil && s.readySig.Get()
	})
	if s.acp == nil || s.acpSID == "" {
		t.Fatalf("opened session attached no agent: %+v", s.acp)
	}
	if s.status.Get() == statusFailed {
		t.Fatalf("opened session failed: %s", s.notice.Get())
	}
}
