//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func managementFixture(t *testing.T, pane string, width core.Points, dark bool) (*app, *nsgotest.App) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	theme := "light"
	if dark {
		theme = "dark"
	}
	raw, err := json.Marshal(config{Version: configVersion, Theme: theme, ChatWidthPct: 50, ScanPi: false, AutoModelCatalog: false})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		a.tasks = []*scheduledTask{
			{ID: "review", Name: "每日巡检", Prompt: "检查产品问题", Cron: "0 9 * * *", Backend: "pi", Enabled: true},
			{ID: "summary", Name: "生成工作总结", Prompt: "汇总进展", Cron: "0 18 * * *", Backend: "pi", Enabled: false},
		}
		a.favorites = []favoriteEntry{{ID: "long", Kind: favoriteReply, SessionTitle: "排查记录", Prompt: "怎样验证", Text: "# 记录\n\n" + strings.Repeat("需要完整保留的收藏正文。\n\n", 28) + "末尾证据"}}
		p, _ := a.pane(pane)
		p.Set(true)
		a.activePane.Set(pane)
		return a.paneView()
	}, nsgotest.Size(width, 760), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, Dark: dark}))
	t.Cleanup(a.closeDiag)
	t.Cleanup(sessionDraftWrites.Wait)
	return a, screen
}

func TestManagementPagesUseWorkspaceWidth(t *testing.T) {
	for _, pane := range []string{paneAgents, paneTasks, paneFavorites} {
		t.Run(pane, func(t *testing.T) {
			a, screen := managementFixture(t, pane, 1100, false)
			column := screen.Find("id:pane-column")
			if got := column.Bounds().Size.Width; got < 1060 {
				t.Fatalf("management page still follows chat width: %v", got)
			}
			before := column.ID
			screen.Post(func() { a.chatWidthPctSig.Set(90) })
			if after := screen.Find("id:pane-column"); after.ID != before {
				t.Fatal("chat reading width remounted the management page")
			}
		})
	}
}

func TestManagementPagesCompactLayoutKeepsActions(t *testing.T) {
	for _, tt := range []struct{ pane, search, action string }{
		{paneAgents, "agent-search", "agent-new"},
		{paneTasks, "task-search", "task-new"},
		{paneFavorites, "favorite-search", "favorite-detail-copy-long"},
	} {
		t.Run(tt.pane, func(t *testing.T) {
			_, screen := managementFixture(t, tt.pane, 1100, true)
			screen.Focus("id:" + tt.search)
			before := screen.Find("id:" + tt.search).ID
			screen.Resize(420, 560)
			field := screen.Find("id:" + tt.search)
			if field.ID != before || !field.Focused {
				t.Fatal("responsive layout replaced or blurred the search field")
			}
			bounds := screen.Find("id:" + tt.action).Bounds()
			if bounds.Size.Width <= 0 || bounds.Origin.X+bounds.Size.Width > 404 || bounds.Origin.Y < 0 || bounds.Origin.Y+bounds.Size.Height > 560 {
				t.Fatalf("compact action is clipped or lacks the right inset: %v", bounds)
			}
			if tt.pane == paneAgents {
				screen.Press("id:agent-new")
				screen.WaitFor("id:agent-form", 5*time.Second)
				dialogInside(t, screen, "id:agent-cancel", 420, 560)
				dialogInside(t, screen, "id:agent-save", 420, 560)
			}
		})
	}
}

func TestTasksManagementSearchAndStateFilter(t *testing.T) {
	_, screen := managementFixture(t, paneTasks, 1000, false)
	screen.Type("id:task-search", "巡检")
	if !screen.Exists("id:task-row-review") || screen.Exists("id:task-row-summary") {
		t.Fatal("task search did not restrict the list")
	}
	screen.Clear("id:task-search")
	screen.Focus("id:task-filter-disabled")
	screen.Key("Return")
	if !screen.Exists("id:task-row-summary") || screen.Exists("id:task-row-review") {
		t.Fatal("keyboard state filter did not show only disabled tasks")
	}
}

func TestFavoritesManagementPreviewAndWindow(t *testing.T) {
	for _, dark := range []bool{false, true} {
		t.Run(fmt.Sprintf("dark=%t", dark), func(t *testing.T) {
			a, screen := managementFixture(t, paneFavorites, 1000, dark)
			screen.Focus("id:favorite-select-long")
			screen.Key("Return")
			screen.WaitFor("id:favorite-detail-long", 5*time.Second)
			screen.Focus("id:favorite-detail-copy-long")
			screen.Key("Return")
			if got := screen.Clipboard; !strings.HasSuffix(got, "末尾证据") {
				t.Fatalf("preview copy lost the full body: %q", got)
			}
			screen.Press("id:favorite-view-long")
			screen.WaitFor("id:favorite-full-detail", 5*time.Second)
			body := screen.Find("id:favorite-full-scroll")
			if body.Content.Height <= body.Bounds().Size.Height {
				t.Fatal("full favorite should scroll within the dialog")
			}
			screen.Scroll("id:favorite-full-scroll", body.Content.Height)
			screen.WaitFor("id:favorite-full-scroll >> text:末尾证据", 5*time.Second)
			screen.Press("id:favorite-full-close")
			screen.WaitForGone("id:favorite-full-detail", 5*time.Second)
			screen.Find("id:favorite-detail-long")
			screen.Post(func() {
				a.favMu.Lock()
				for i := 0; i < 300; i++ {
					a.favorites = append(a.favorites, favoriteEntry{ID: fmt.Sprint(i), Kind: favoriteReply, Text: "更多正文"})
				}
				a.favMu.Unlock()
				a.favRev.Update(func(n int) int { return n + 1 })
			})
			if n := len(screen.Query("id:favorite-card")); n > 30 {
				t.Fatalf("large favorites rendered every row: %d", n)
			}
			screen.Type("id:favorite-search", "不存在的收藏")
			if screen.Exists("id:favorite-detail-long") {
				t.Fatal("an entry hidden by search remained in the detail pane")
			}
		})
	}
}
