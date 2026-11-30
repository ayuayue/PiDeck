//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestDiagLogCompactRowsAndDetails(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("headless layout and interaction regression")
	}
	for _, width := range []core.Points{1040, 520} {
		t.Run(fmt.Sprint(width), func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			at := time.Date(2026, 11, 27, 17, 26, 19, 0, time.Local)
			events := []diagEvent{
				{ID: "action", Time: at, Level: "info", Category: "session", Session: "abc123def456", Text: "打开会话"},
				{ID: "detail", Time: at, Level: "error", Category: "session", Session: "abc123def456", Text: "回合结束 · 模型 provider/model · 状态 failed · 工具 3 · 输入 1200 / 输出 340 Token · " + strings.Repeat("远端连接超时，需要检查代理设置。", 12)},
			}
			root := func(cx *core.Scope) core.Node {
				a := newApp(cx)
				return core.Scroll{TestID: "compact-log-scroll", Style: ui.FillRest, Children: []core.Node{
					core.View{TestID: "compact-log-content", Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset}}, Children: []core.Node{
						a.diagLogRow(cx, events[0]), a.diagLogRow(cx, events[1]),
					}},
				}}
			}
			screen := nsgotest.Start(t, root, nsgotest.Size(width, 420), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))
			screen.WaitFor("id:diag-log-expand-action", 3*time.Second)
			if h := screen.Find("id:diag-log-action").Bounds().Size.Height; h > 44 {
				t.Fatalf("single-action log height = %v, want <= 44", h)
			}
			screen.WaitFor("id:diag-log-preview-detail", 3*time.Second)
			button := screen.Find("id:diag-log-copy-detail").Bounds()
			viewport := screen.Find("id:compact-log-scroll").Bounds()
			if button.Origin.X+button.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset {
				t.Fatalf("log action %v enters the scrollbar gutter of %v", button, viewport)
			}
			screen.Press("id:diag-log-expand-action")
			screen.WaitFor("id:diag-log-details-action", 3*time.Second)
			screen.WaitFor("text:此历史记录只保存了动作，未包含更多运行细节。", 3*time.Second)
			if len(screen.Query("text:abc123def456")) == 0 {
				t.Fatal("short log details omitted the session correlation")
			}
			screen.Press("id:diag-log-expand-action")
			if len(screen.Query("id:diag-log-details-action")) != 0 {
				t.Fatal("short log details did not collapse")
			}
			screen.Press("id:diag-log-expand-detail")
			screen.WaitFor("id:diag-log-details-detail", 3*time.Second)
			screen.Press("id:diag-log-copy-detail")
			if !strings.HasSuffix(screen.Clipboard, events[1].Text) || !strings.Contains(screen.Clipboard, "2026-11-27 17:26:19") {
				t.Fatal("copy omitted full details or the date")
			}
		})
	}
}
