//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestOverviewChangePathsShrinkInsideScrollbarGutter(t *testing.T) {
	for _, width := range []core.Points{260, 420} {
		t.Run(fmt.Sprint(width), func(t *testing.T) {
			var tools []toolRun
			for i := range overviewChangeLimit {
				tools = append(tools, toolRun{Action: "编辑", Added: 12345, Removed: 67890,
					Detail: filepath.Join(strings.Repeat("long-directory-", 12), fmt.Sprintf("%s-%d.go", strings.Repeat("长文件名", 20), i))})
			}
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				cx.SetTheme(viewkit.Theme())
				a := &app{cx: cx}
				s := &session{turns: core.NewSignalFunc(cx, []turn{{ID: "changes", Steps: []turnStep{{Tools: tools}}}}, nil)}
				return core.Scroll{TestID: "changes-scroll", Style: ui.FillRest, Children: []core.Node{
					core.View{TestID: "changes-content", Style: core.Style{Padding: core.Edges{Right: viewkit.PanelInset, Left: 2}},
						Children: []core.Node{a.overviewChanges(s)}},
				}}
			}, nsgotest.Size(width, 220), nsgotest.Idiom(core.IdiomDesktop))
			viewport := screen.Find("id:changes-scroll").Bounds()
			if screen.FindMounted("id:changes-content").Bounds().Size.Height <= viewport.Size.Height {
				t.Fatal("fixture must overflow vertically")
			}
			row := screen.FindMounted("id:overview-change-0").Bounds()
			added := screen.FindMounted("id:overview-change-0 >> text:+12345").Bounds()
			removed := screen.FindMounted("id:overview-change-0 >> text:−67890").Bounds()
			if right := removed.Origin.X + removed.Size.Width; right > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+0.5 {
				t.Errorf("change counters extend into scrollbar gutter: right=%v viewport=%+v", right, viewport)
			}
			for _, text := range []string{filepath.Base(tools[0].Detail), filepath.Dir(tools[0].Detail)} {
				bounds := screen.FindMounted("id:overview-change-0 >> text:" + text).Bounds()
				if bounds.Size.Width <= 0 || bounds.Origin.X < row.Origin.X-0.5 || bounds.Origin.X+bounds.Size.Width > added.Origin.X-7.5 {
					t.Errorf("path overlaps counters instead of shrinking: text=%q bounds=%+v added=%+v row=%+v", text, bounds, added, row)
				}
			}
			screen.Screenshot(fmt.Sprintf("ui-audit/overview-changes-%v", width))
		})
	}
}

func TestOverviewKeepsContentClearOfScrollbar(t *testing.T) {
	for _, width := range []core.Points{260, 420} {
		t.Run(fmt.Sprint(width), func(t *testing.T) {
			t.Setenv("PIDECK_V2_HOME", t.TempDir())
			t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
			t.Setenv("PIDECK_V2_LANG", "zh-CN")
			project := t.TempDir()
			var a *app
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newApp(cx)
				s := a.makeSession(sessionMeta{ID: "overview-gutter", Cwd: project,
					Title: strings.Repeat("检查右侧概览的长标题与路径布局", 4)}, localTarget)
				s.File = filepath.Join(project, ".pi", "sessions", "overview-gutter.jsonl")
				s.loaded.Set(true)
				s.readySig.Set(true)
				a.setPanelOpen(s, panelOverviewSession, true)
				a.activeID.Set(s.ID)
				return a.drawerOverview()
			}, nsgotest.Size(width, 220))
			t.Cleanup(a.closeDiag)
			screen.WaitFor("id:overview-scroll", 5*time.Second)
			viewport := screen.Find("id:overview-scroll").Bounds()
			content := screen.FindMounted("id:overview-content").Bounds()
			if content.Size.Height <= viewport.Size.Height {
				t.Fatalf("fixture does not overflow: content=%+v viewport=%+v", content, viewport)
			}
			for _, id := range []string{"overview-rename", "overview-ws-copy", "overview-file-copy", "overview-copy-id", "overview-fav-model"} {
				bounds := screen.FindMounted("id:" + id).Bounds()
				gap := viewport.Origin.X + viewport.Size.Width - bounds.Origin.X - bounds.Size.Width
				if gap < viewkit.PanelInset-0.5 {
					t.Errorf("%s leaves %.1f points for the scrollbar, want at least %v", id, gap, viewkit.PanelInset)
				}
			}
		})
	}
}
