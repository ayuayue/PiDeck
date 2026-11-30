//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestDiagLogPagesAndExpandedRecord(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	home := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	j := newDiagJournal(filepath.Join(home, "logs", "events.jsonl"))
	for i := range 125 {
		ev := journalEvent(i+1, "git", "error")
		ev.Text = fmt.Sprintf("page-fixture-%03d", i)
		if i == 124 {
			ev.Text += "\n" + strings.Repeat("detail line\n", 8) + "last detail"
		}
		j.append(ev)
	}
	j.close()
	screen := nsgotest.Start(t, Root, nsgotest.Size(1200, 860))
	screen.Press("label:设置")
	screen.Press("id:settings-tab-diagnostics")
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("text:正在读取日志…")) == 0 })
	screen.Type("id:diag-log-query", "page-fixture")
	screen.Press("id:diag-log-search")
	screen.WaitFor("text:共 125 条匹配，已显示 50 条", 5*time.Second)
	screen.WaitFor("id:diag-log-expand-125", 5*time.Second)
	screen.Press("id:diag-log-expand-125")
	screen.Press("id:diag-log-copy-125")
	if !strings.HasSuffix(screen.Clipboard, "last detail") {
		t.Fatal("copy truncated the expanded log")
	}
	screen.Scroll("id:settings-page", 240)
	screen.Advance(200 * time.Millisecond)
	if screen.Find("id:settings-page").Offset.Y <= 0 {
		t.Fatal("log fixture did not scroll")
	}
	screen.Press("id:diag-log-pages >> label:" + apptext.T("下一页"))
	screen.WaitFor("text:"+apptext.T("第 %d / %d 页 · 每页 %d 条", 2, 3, 50), 5*time.Second)
	if got := screen.Find("id:settings-page").Offset.Y; got != 0 {
		t.Fatalf("next log page retained scroll offset %v", got)
	}
	screen.Press("id:diag-log-pages >> label:" + apptext.T("下一页"))
	screen.WaitFor("text:共 125 条匹配，已显示 25 条", 5*time.Second)
	screen.WaitFor("text:page-fixture-024", 5*time.Second)
	// Switching sections must retain the active query and page.
	screen.Press("id:diag-tab-runtime")
	screen.Press("id:diag-tab-logs")
	screen.WaitFor("text:"+apptext.T("第 %d / %d 页 · 每页 %d 条", 3, 3, 50), 5*time.Second)
	screen.Press("id:diag-log-manage")
	screen.WaitFor("id:diag-log-management", 5*time.Second)
	screen.Press("id:diag-log-back")
	screen.WaitFor("text:"+apptext.T("第 %d / %d 页 · 每页 %d 条", 3, 3, 50), 5*time.Second)
	screen.WaitFor("text:page-fixture-024", 5*time.Second)
	screen.Press("id:diag-log-filters")
	screen.Press("id:diag-log-reset")
	screen.WaitFor("text:"+apptext.T("第 %d / %d 页 · 每页 %d 条", 1, 3, 50), 5*time.Second)
}

func TestDiagLogManagementScopeAndFeedback(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	screen := nsgotest.Start(t, Root, nsgotest.Size(900, 560))
	screen.Press("label:设置")
	screen.Press("id:settings-tab-diagnostics")
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("text:正在读取日志…")) == 0 })
	screen.Press("id:diag-log-manage")
	screen.WaitFor("id:diag-log-management", 5*time.Second)
	if !screen.Find("id:diag-log-clear-filtered").Props.Disabled {
		t.Fatal("unfiltered cleanup must not silently become clear-all")
	}
	screen.Press("id:diag-log-copy-directory")
	screen.WaitFor("text:日志目录路径已复制。", 5*time.Second)
	if screen.Clipboard == "" || len(screen.Query("text:"+screen.Clipboard)) == 0 {
		t.Fatal("directory action did not copy its visible path")
	}
	screen.Press("id:diag-log-clear-all")
	screen.WaitFor("id:confirm-cancel", 5*time.Second)
	screen.Press("id:confirm-cancel")
	screen.WaitFor("id:diag-log-management", 5*time.Second)
	screen.Press("id:diag-log-back")
	screen.WaitFor("id:diag-log-browser", 5*time.Second)
}

func TestDiagLogSeverityQuickFilters(t *testing.T) {
	home := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	j := newDiagJournal(filepath.Join(home, "logs", "events.jsonl"))
	for i, level := range []string{"info", "warn", "error", "exception"} {
		ev := journalEvent(i+1, "git", level)
		ev.Text = "severity-fixture-" + level
		j.append(ev)
	}
	j.close()
	screen := nsgotest.Start(t, Root, nsgotest.Size(1000, 640))
	screen.Press("label:设置")
	screen.Press("id:settings-tab-diagnostics")
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("text:正在读取日志…")) == 0 })
	screen.Type("id:diag-log-query", "severity-fixture")
	screen.Press("id:diag-log-search")
	screen.WaitFor("text:共 4 条匹配，已显示 4 条", 5*time.Second)
	for _, level := range []string{"error", "exception", "warn", "info"} {
		screen.Press("id:diag-log-severity-" + level)
		screen.WaitFor("text:共 1 条匹配，已显示 1 条", 5*time.Second)
		screen.WaitFor("text:severity-fixture-"+level, 5*time.Second)
	}
	screen.Press("id:diag-log-severity-all")
	screen.WaitFor("text:共 4 条匹配，已显示 4 条", 5*time.Second)
	if len(screen.Query("id:diag-log-category")) != 0 {
		t.Fatal("severity shortcuts should not open advanced filters")
	}
}

func TestDiagLogBrowserFiltersAndConfirmsCleanup(t *testing.T) {
	home := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	path := filepath.Join(home, "logs", "events.jsonl")
	j := newDiagJournal(path)
	for i, category := range []string{"git", "git", "session"} {
		ev := journalEvent(i+1, category, "info")
		if i == 0 {
			ev.Level = "error"
		}
		ev.Text = "history-fixture"
		j.append(ev)
	}
	j.close()

	screen := nsgotest.Start(t, Root, nsgotest.Size(1200, 900))
	screen.Press("label:设置")
	screen.Press("id:settings-tab-diagnostics")
	screen.WaitFor("id:diag-log-browser", 5*time.Second)
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("text:正在读取日志…")) == 0 })
	screen.Type("id:diag-log-query", "history-fixture")
	screen.Press("id:diag-log-search")
	screen.WaitFor("text:共 3 条匹配，已显示 3 条", 5*time.Second)
	if len(screen.Query("id:diag-log-category")) != 0 || len(screen.Query("id:diag-log-clear-all")) != 0 {
		t.Fatal("advanced filters and cleanup should be collapsed by default")
	}
	screen.Press("id:diag-log-filters")
	screen.Press("id:diag-log-category")
	screen.Press("id:diag-log-category-4") // Select's Git option.
	screen.WaitFor("text:共 2 条匹配，已显示 2 条", 5*time.Second)
	screen.Press("id:diag-log-severity-error")
	screen.WaitFor("text:共 1 条匹配，已显示 1 条", 5*time.Second)

	screen.Press("id:diag-log-manage")
	screen.WaitFor("id:diag-log-management", 5*time.Second)
	if len(screen.Query("id:diag-log-list")) != 0 {
		t.Fatal("management must open a distinct operation page")
	}
	screen.WaitFor("text:匹配日志：1 条", 5*time.Second)
	screen.Press("id:diag-log-clear-filtered")
	screen.WaitFor("id:confirm-cancel", 5*time.Second)
	if len(screen.Query("text:关键词：history-fixture")) < 2 {
		t.Fatal("cleanup confirmation did not repeat the applied query scope")
	}
	screen.Press("id:confirm-cancel")
	screen.WaitFor("id:diag-log-management", 5*time.Second)
	screen.Press("id:diag-log-back")
	screen.Press("id:diag-log-refresh")
	screen.WaitFor("text:共 1 条匹配，已显示 1 条", 5*time.Second)
	screen.Press("id:diag-log-manage")
	screen.Press("id:diag-log-clear-filtered")
	screen.Press("id:confirm-ok")
	screen.WaitFor("text:已清理 1 条日志。", 5*time.Second)
	screen.WaitFor("text:匹配日志：0 条", 5*time.Second)

	// Read the persisted history independently: only the confirmed match
	// should be gone; the other category and severity must survive.
	reader := newDiagJournal(path)
	defer reader.close()
	got, err := reader.query(diagFilter{Text: "history-fixture"}, 100)
	if err != nil || got.Total != 2 {
		t.Fatalf("persisted survivors = %+v, %v", got, err)
	}
	for _, ev := range got.Events {
		if ev.ID == "1" {
			t.Fatalf("cleared record survived: %+v", ev)
		}
	}

	screen.Press("id:diag-log-clear-all")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	// A record generated while the confirmation is open must survive even
	// when the user chooses to clear every category.
	writer := newDiagJournal(path)
	writer.append(diagEvent{Version: 1, ID: "after-confirmation", Time: time.Now(), Level: "info", Category: "session", Text: "history-fixture-new"})
	writer.close()
	screen.Press("id:confirm-ok")
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("text:正在处理日志…")) == 0 })
	got, err = reader.query(diagFilter{Text: "history-fixture"}, 100)
	if err != nil || got.Total != 1 || got.Events[0].ID != "after-confirmation" {
		t.Fatalf("records generated during confirmation = %+v, %v", got, err)
	}
}
