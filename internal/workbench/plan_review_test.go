//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"
	"testing"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

func TestPlanApprovalCard(t *testing.T) {
	built, screen, s := newAskApp(t)
	var steps []string
	for i := 1; i <= 18; i++ {
		steps = append(steps, fmt.Sprintf("%d. 检查配置并验证这个步骤的完整内容，确保窄窗口仍能阅读所有说明。", i))
	}
	steps = append(steps, "19. 最后一步：核对修改并交付验证结果。")
	plan := strings.Join(steps, "\n\n")
	ask := askFromPi(uiRequest{ID: "plan-review", Method: "select",
		Title:   "[PI_DECK_PLAN_NEXT] 计划草案已就绪（19 步），是否执行？\n具体计划可点击下方待办查看详细列表\n\n" + plan,
		Options: []string{"开始执行|恢复写权限，按步骤改代码并勾进度", "先不执行|结束本轮，保持只读；再发消息后 AI 才继续"}})
	if strings.Contains(ask.Title, "具体计划") || ask.Message != plan {
		t.Fatalf("plan should be separated from the heading: title=%q message=%q", ask.Title, ask.Message)
	}
	screen.Post(func() {
		built.setAgentMode(s, modePlan)
		s.extWidgets = map[string][]string{"pi-deck-plan-todos": {"计划草案 19 步", "☐ 1. 检查配置"}}
		built.enqueueAsk(s, ask)
		built.bumpSessionUI(s)
	})
	screen.Settle()
	for _, size := range [][2]core.Points{{1280, 860}, {480, 640}} {
		screen.Resize(size[0], size[1])
		screen.Find("id:plan-review")
		if screen.Exists("id:todo-bar") {
			t.Fatal("approval should show the plan once, without the duplicate todo strip")
		}
		viewport := screen.Find("id:plan-review-scroll").Bounds()
		content := screen.Find("id:plan-review-content").Bounds()
		if viewport.Size.Height <= 0 || content.Size.Height <= viewport.Size.Height {
			t.Fatalf("long plan needs a bounded reading area: viewport=%v content=%v", viewport, content)
		}
		if content.Origin.X+content.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
			t.Fatalf("plan content overlaps scrollbar gutter: viewport=%v content=%v", viewport, content)
		}
		pane := screen.Find("id:transcript").Bounds()
		for _, opt := range ask.Choices {
			button := screen.Find("id:ask-option-" + opt.Value).Bounds()
			if button.Origin.Y < viewport.Origin.Y+viewport.Size.Height || button.Origin.Y+button.Size.Height > pane.Origin.Y+pane.Size.Height ||
				button.Origin.X < pane.Origin.X || button.Origin.X+button.Size.Width > pane.Origin.X+pane.Size.Width {
				t.Fatalf("action must remain below the plan and inside the chat pane: button=%v pane=%v", button, pane)
			}
		}
		card := screen.Find("id:plan-review").Bounds()
		close := screen.Find("id:ask-card-close").Bounds()
		if close.Origin.X+close.Size.Width > card.Origin.X+card.Size.Width || close.Origin.Y < card.Origin.Y {
			t.Fatalf("close action must stay inside the narrow card: close=%v card=%v", close, card)
		}
		if offset := screen.Find("id:plan-review-scroll").Offset.Y; offset > 0 {
			screen.Scroll("id:plan-review-scroll", -offset)
		}
		shot(screen, fmt.Sprintf("plan-review-%d", int(size[0])))
		screen.Scroll("id:plan-review-scroll", screen.Find("id:plan-review-scroll").Content.Height)
		end := screen.Find("text:最后一步：核对修改并交付验证结果。").WindowFrame()
		if end.Origin.Y < viewport.Origin.Y-1 || end.Origin.Y+end.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 {
			t.Fatalf("last step remains unreadable after scrolling: end=%v viewport=%v", end, viewport)
		}
	}
	screen.Press("id:ask-option-" + ask.Choices[1].Value)
	if modeOf(s) != modePlan || s.showingAsk() != nil {
		t.Fatal("deferring execution must settle the request and keep read-only plan mode")
	}
}

func TestPlanApprovalActions(t *testing.T) {
	for _, action := range []string{"execute", "defer", "close"} {
		t.Run(action, func(t *testing.T) {
			built, screen, s := newAskApp(t)
			ask := askFromPi(uiRequest{ID: "short-plan", Method: "select",
				Title:   "[PI_DECK_PLAN_NEXT] 计划草案已就绪（2 步），是否执行？\n\n1. 定位计划展示问题。\n\n2. 优化界面并验证完整步骤可见。",
				Options: []string{"开始执行|恢复写权限，按步骤改代码并勾进度", "先不执行|保持只读"}})
			screen.Post(func() {
				built.setAgentMode(s, modePlan)
				built.enqueueAsk(s, ask)
			})
			screen.Settle()
			if action == "execute" {
				shot(screen, "plan-review-short")
				screen.Press("id:ask-option-" + ask.Choices[0].Value)
			} else if action == "defer" {
				screen.Press("id:ask-option-" + ask.Choices[1].Value)
			} else {
				screen.Press("id:ask-card-close")
			}
			want := modeNormal
			if action == "defer" {
				want = modePlan
			}
			if s.showingAsk() != nil || modeOf(s) != want {
				t.Fatalf("action %s: ask=%v mode=%s, want settled and %s", action, s.showingAsk(), modeOf(s), want)
			}
		})
	}
}

func TestPlanWidgetExpandsFullSteps(t *testing.T) {
	built, screen, s := newAskApp(t)
	step := strings.Repeat("核对配置、错误路径与验证结果，", 20) + "保留步骤末尾。"
	built.onPiUI(s, uiRequest{Method: "setWidget", WidgetKey: "pi-deck-plan-todos",
		WidgetLines: []string{"计划草案 1 步", "☐ 1. " + step}})
	screen.Settle()
	if !built.panelOpen(s, panelTodo, false) {
		t.Fatal("a newly published plan must start expanded")
	}
	screen.Find("id:todo-bar >> text:计划")
	text := screen.Find("text:保留步骤末尾。")
	if text.MaxLines != 0 || text.Ellipsize == core.EllipsizeTail {
		t.Fatalf("expanded plan steps must not be truncated: maxLines=%d ellipsize=%v", text.MaxLines, text.Ellipsize)
	}
	screen.Press("id:todo-bar")
	built.onPiUI(s, uiRequest{Method: "setWidget", WidgetKey: "pi-deck-plan-todos",
		WidgetLines: []string{"计划进度 1/1", "☑ 1. " + step}})
	screen.Settle()
	if built.panelOpen(s, panelTodo, false) {
		t.Fatal("progress updates must preserve the user's collapsed state")
	}
}
