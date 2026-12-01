//go:build !js && !android && !ios

package workbench

// The tray menu: its labels, and its shape on an app with nothing open.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestTrayLabels(t *testing.T) {
	// Another test may have left the app in English.
	apptext.SetLanguage(apptext.LangZhCN)
	t.Cleanup(func() { apptext.SetLanguage(apptext.LangZhCN) })

	cases := []struct{ name, path, want string }{
		{"PiDeck", "/Users/me/PiDeck", "PiDeck"},
		{"same", "/work/same", "same"},
		{"", "/work/folder", "folder"},
		{"nested", `C:\Users\me\Projects\app`, `nested · app`},
	}
	for _, c := range cases {
		if got := trayProjectLabel(c.name, c.path); got != c.want {
			t.Errorf("trayProjectLabel(%q, %q) = %q, want %q", c.name, c.path, got, c.want)
		}
	}
	if got := traySessionLabel("修一下登录", "PiDeck"); got != "修一下登录 · PiDeck" {
		t.Errorf("session label = %q", got)
	}
	if got := traySessionLabel("  ", ""); got != "未命名会话" {
		t.Errorf("empty session label = %q", got)
	}
	if got := traySessionLabel("only", " "); got != "only" {
		t.Errorf("session label without a project = %q", got)
	}
}

func TestTrayMenuShape(t *testing.T) {
	built, _ := startTrayTestApp(t)

	items := built.trayMenu()
	if len(items) < 8 {
		t.Fatalf("tray menu has %d entries, want the full menu", len(items))
	}
	if !items[0].Disabled {
		t.Error("the first row is the version, which is read-only")
	}
	last := items[len(items)-1]
	if last.Label != "退出" || last.OnSelect == nil {
		t.Fatalf("last row = %+v, want 退出", last)
	}
	labels := map[string]desktopItem{}
	for _, it := range items {
		labels[it.Label] = desktopItem{disabled: it.Disabled, sub: len(it.Items), actionable: it.OnSelect != nil}
	}
	if item := labels["检查更新…"]; !item.actionable {
		t.Fatal("tray menu has no actionable update check")
	}
	for _, want := range []string{"显示 PiDeck", "新建会话", "最近会话", "打开项目", "定时任务",
		"打开数据目录", "打开日志目录", "设置…", "重启"} {
		if _, ok := labels[want]; !ok {
			t.Errorf("tray menu has no %q", want)
		}
	}
	// Nothing open yet: the lists say so rather than showing an empty menu.
	if !labels["最近会话"].disabled || !labels["打开项目"].disabled || !labels["定时任务"].disabled {
		t.Errorf("empty lists should be disabled: %+v", labels)
	}
}

// desktopItem is what the shape test reads off a menu row.
type desktopItem struct {
	disabled, actionable bool
	sub                  int
}

// startTrayTestApp builds the app with an empty home, the way the tray sees it.
func startTrayTestApp(t *testing.T) (*app, *nsgotest.App) {
	t.Helper()
	// Another test may have left the app in English.
	apptext.SetLanguage(apptext.LangZhCN)
	t.Cleanup(func() { apptext.SetLanguage(apptext.LangZhCN) })
	home := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	raw, err := json.Marshal(config{Version: 1, Theme: "system", SidebarOpen: true, ScanPi: false})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	var built *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		built = newApp(cx)
		return built.view()
	}, nsgotest.Size(1200, 800))
	if built == nil {
		t.Fatal("the app did not build")
	}
	screen.Settle()
	return built, screen
}

// trayPress finds the tray row with label and returns its action.
func trayPress(t *testing.T, screen *nsgotest.App, a *app, label string) func() {
	t.Helper()
	var press func()
	onNativeUI(t, screen, a, func() {
		for _, it := range a.trayMenu() {
			if it.Label == label {
				press = it.OnSelect
			}
		}
	})
	if press == nil {
		t.Fatalf("the tray has no actionable %q", label)
	}
	return press
}

// TestTrayFolderItemsOpenTheFolder guards both folder rows. They must hand
// the folder itself to the file manager: a file: URL opens nothing on a
// Windows machine without a handler for the scheme, which is what "the item
// does nothing" looked like. A folder that is gone therefore reports the
// failure instead of being accepted silently.
func TestTrayFolderItemsOpenTheFolder(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("the silent file: URL is Windows' path; other hosts open it themselves")
	}
	for _, c := range []struct {
		label string
		gone  func(home string) string
		move  func(a *app, path string)
	}{
		{"打开数据目录",
			func(home string) string { return filepath.Join(home, "gone-data") },
			func(a *app, path string) { a.st.dir = path }},
		{"打开日志目录",
			func(home string) string { return filepath.Join(home, "gone-logs", "events.jsonl") },
			func(a *app, path string) { a.diagPath = path }},
	} {
		t.Run(c.label, func(t *testing.T) {
			built, screen := startTrayTestApp(t)
			gone := c.gone(t.TempDir())
			onNativeUI(t, screen, built, func() { c.move(built, gone) })
			press := trayPress(t, screen, built, c.label)
			onNativeUI(t, screen, built, press)
			screen.WaitFor("text:打不开文件夹", 5*time.Second)
		})
	}
}
