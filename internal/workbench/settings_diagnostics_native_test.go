//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

// This fixture uses the real operational logger, so screenshots cannot
// substitute invented verbose messages for action-only records.
func TestNativeDiagLogDenseScreens(t *testing.T) {
	if nsgotest.Target() == "" {
		t.Skip("native screenshot fixture")
	}
	built, screen := startNativeSettingsApp(t)
	var detailedID string
	onNativeUI(t, screen, built, func() {
		s := &session{ID: "dense-fixture", model: core.NewSignal(built.cx, modelInfo{Provider: "fixture", ID: "fixture-model"}),
			turns: core.NewSignalFunc(built.cx, []turn{}, nil)}
		for i := range 24 {
			start := built.cx.Now().Add(-12500 * time.Millisecond)
			item := turn{ID: fmt.Sprint(i), Model: "fixture/fixture-model", Start: start, End: start.Add(12 * time.Second),
				Status: chat.Completed, Tools: 3, Usage: usageInfo{Input: 1200 + i, Output: 340, CacheRead: 800}}
			name := []string{eventSessionOpened, eventTurnStart, eventTurnDone}[i%3]
			if name == eventTurnStart {
				item.Status, item.End = chat.Running, time.Time{}
			} else if i%5 == 0 {
				item.Status = chat.Failed
			}
			s.turns.Set([]turn{item})
			built.recordAppEvent(name, appEvent{Session: s})
		}
		events := built.diagSnapshot()
		detailedID = events[len(events)-1].ID
		built.logEvent("info", "session", s.ID, "打开会话")
		built.openSettingsPane()
		built.openSettingsSection("diagnostics")
	})
	screen.WaitFor("id:diag-log-expand-"+detailedID, 5*time.Second)
	shot(screen, "diagnostics/logs-dense-light")
	screen.Press("id:diag-log-expand-" + detailedID)
	screen.WaitFor("id:diag-log-details-"+detailedID, 5*time.Second)
	shot(screen, "diagnostics/logs-dense-detail")
	screen.Press("id:diag-log-expand-" + detailedID)
	screen.Resize(900, 560)
	shot(screen, "diagnostics/logs-dense-narrow")
	onNativeUI(t, screen, built, func() { built.theme.Set("dark"); built.applyTheme() })
	screen.WaitFor("id:diag-log-expand-"+detailedID, 5*time.Second)
	shot(screen, "diagnostics/logs-dense-dark")
}

// All records are fixtures. No real process is started or stopped.
func TestNativeDiagnosticsScreens(t *testing.T) {
	if nsgotest.Target() == "" {
		t.Skip("native screenshot fixture")
	}
	built, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, built, func() {
		messages := []string{
			"诊断示例 · Git 拉取失败：远端拒绝访问，请检查当前仓库的凭据。\n操作：git pull --ff-only\n退出码：128\n重试前请确认远端地址与账户权限。错误详情：认证请求已被服务器拒绝，当前凭据可能已过期，或此账户没有读取目标仓库的权限。请更新凭据后重新执行拉取；现有工作区文件保持不变。此条记录用于验证长日志的截断、展开和完整复制。",
			"诊断示例 · ACP 握手完成，建立会话耗时 842 ms。",
			"诊断示例 · 已重新加载会话，恢复 24 条消息。",
			"诊断示例 · 通知已发送，当前窗口位于后台。",
			"诊断示例 · 终端命令执行完成，用时 1.2 s。",
		}
		for i := range 76 {
			ev := journalEvent(10000+i, "session", "info")
			ev.Time = time.Now().Add(-time.Duration(i) * time.Minute)
			ev.Text = messages[i%len(messages)]
			if i%len(messages) == 0 {
				ev.Category, ev.Level = "git", "error"
			}
			built.diagJournal.append(ev)
		}
		built.openSettingsPane()
		built.openSettingsSection("diagnostics")
	})
	screen.WaitFor("id:diag-log-browser", 10*time.Second)
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("text:正在读取日志…")) == 0 })
	screen.Type("id:diag-log-query", "诊断示例")
	screen.Press("id:diag-log-search")
	screen.WaitFor("text:共 76 条匹配，已显示 50 条", 5*time.Second)
	shot(screen, "diagnostics/logs-light")
	screen.Press("id:diag-log-filters")
	shot(screen, "diagnostics/log-filters")
	screen.Press("id:diag-log-filters")
	screen.Resize(900, 560)
	shot(screen, "diagnostics/logs-narrow")
	screen.Press("id:diag-log-severity-error")
	screen.WaitFor("text:共 16 条匹配，已显示 16 条", 5*time.Second)
	shot(screen, "diagnostics/log-errors-narrow")
	screen.Press("id:diag-log-manage")
	screen.WaitFor("id:diag-log-management", 5*time.Second)
	shot(screen, "diagnostics/log-management-narrow")
	screen.Press("id:diag-log-copy-directory")
	screen.WaitFor("text:日志目录路径已复制。", 5*time.Second)
	shot(screen, "diagnostics/log-management-feedback")
	screen.Press("id:diag-log-clear-filtered")
	screen.WaitFor("id:confirm-cancel", 5*time.Second)
	shot(screen, "diagnostics/log-cleanup-confirm")
	screen.Press("id:confirm-cancel")
	screen.Press("id:diag-log-back")
	screen.Resize(1200, 760)
	onNativeUI(t, screen, built, func() { built.theme.Set("dark"); built.applyTheme() })
	screen.WaitFor("id:diag-log-browser", 5*time.Second)
	screen.WaitUntil(5*time.Second, func() bool { return len(screen.Query("text:正在读取日志…")) == 0 })
	shot(screen, "diagnostics/logs-dark")
	screen.Type("id:diag-log-query", "诊断示例")
	screen.Press("id:diag-log-severity-error")
	screen.WaitFor("text:共 16 条匹配，已显示 16 条", 5*time.Second)
	screen.Press("id:diag-log-manage")
	screen.WaitFor("id:diag-log-management", 5*time.Second)
	shot(screen, "diagnostics/log-management-dark")
	screen.Press("id:diag-log-clear-filtered")
	screen.Press("id:confirm-ok")
	screen.WaitFor("text:已清理 16 条日志。", 5*time.Second)
	screen.WaitFor("text:匹配日志：0 条", 5*time.Second)
	shot(screen, "diagnostics/log-cleanup-result")
	screen.Press("id:diag-log-back")
	screen.Press("id:diag-tab-processes")
	rows := make(diagProcs, 23)
	for i := range rows {
		rows[i] = procInfo{Kind: "pi", ID: fmt.Sprint(i), Name: fmt.Sprintf("项目会话 %02d", i+1),
			Detail: "/workspace/fixture/project", State: "就绪", PID: 12000 + i, CanStop: true}
	}
	rows[0].Name, rows[0].State, rows[0].Stderr = "修复登录问题", "运行中", "上一次启动：842 ms"
	rows[1].Kind, rows[1].Name = "shell", "终端 · 前端开发服务"
	onNativeUI(t, screen, built, func() { built.diagProcs.Set(&rows) })
	screen.Press("id:diag-process-select-page")
	shot(screen, "diagnostics/processes-dark")
	screen.Press("id:diag-process-details-pi-0")
	shot(screen, "diagnostics/process-details")
	screen.Resize(900, 560)
	onNativeUI(t, screen, built, func() {
		built.theme.Set("light")
		built.applyTheme()
		built.diagProcs.Set(&rows)
	})
	screen.Press("id:diag-tab-processes")
	onNativeUI(t, screen, built, func() { built.diagProcs.Set(&rows) })
	screen.WaitFor("id:diag-process-browser", 5*time.Second)
	screen.Press("id:diag-process-select-page")
	shot(screen, "diagnostics/processes-narrow")
	screen.Press("id:diag-tab-runtime")
	shot(screen, "diagnostics/runtime-narrow")
}
