package client

import (
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestTranscriptOutlineGroupsPromptsByStableTurn(t *testing.T) {
	messages := []remotewire.Message{
		{Turn: 40, Role: "user", Text: "第一行\n第二行"},
		{Turn: 40, Role: "user", Text: "补充内容"},
		{Turn: 40, Role: "tool", Text: "工具内容"},
		{Turn: 40, Role: "assistant", Text: "回复"},
		{Turn: 41, Role: "image"},
		{Turn: 41, Role: "assistant", Text: "图片回复"},
		{Turn: 42, Role: "thinking", Text: "正在思考"},
	}
	turns := transcriptOutline(messages)
	if len(turns) != 3 || turns[0].turn != 40 || turns[0].prompt != "第一行" || turns[1].turn != 41 || turns[1].prompt != "" || turns[2].turn != 42 {
		t.Fatalf("outline = %#v", turns)
	}
	prepended := transcriptOutline(append([]remotewire.Message{{Turn: 39, Role: "user", Text: "更早"}}, messages...))
	if !slices.Equal(turns, prepended[1:]) {
		t.Fatalf("older page changed existing outline entries: %#v", prepended)
	}
}

func TestMobileTranscriptOutlineJumpsAndNavigates(t *testing.T) {
	var a *mobileApp
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		return a.transcriptList()
	}, nsgotest.Size(360, 640))
	screen.Post(func() {
		a.active.Set("session-a")
		a.messages.Set(navigationTestMessages(0, 90))
	})
	screen.Settle()
	screen.Press("id:mobile-outline-toggle")
	screen.WaitFor("id:mobile-outline-dialog", 5*time.Second)
	shot(screen, "mobile-transcript-outline")
	if got := len(screen.Query("id:mobile-outline-row")); got >= 90 {
		t.Fatalf("outline mounted all %d turns", got)
	}
	screen.Press("id:mobile-outline-list >> role:button 跳到第 1 轮")
	screen.WaitForGone("id:mobile-outline-dialog", 5*time.Second)
	screen.WaitFor("text:导航提问 0", 5*time.Second)
	screen.WaitFor("text:1 / 90", 5*time.Second)
	shot(screen, "mobile-transcript-navigation")
	if screen.Enabled("id:mobile-turn-prev") {
		t.Fatal("previous turn enabled at the start")
	}
	screen.Press("id:mobile-turn-next")
	screen.WaitFor("text:2 / 90", 5*time.Second)
	screen.Press("id:mobile-turn-prev")
	screen.WaitFor("text:1 / 90", 5*time.Second)
	screen.Post(func() { a.scroll.ScrollToEnd(false) })
	screen.WaitFor("text:90 / 90", 5*time.Second)
	if screen.Enabled("id:mobile-turn-next") {
		t.Fatal("next turn enabled at the end")
	}
	screen.Press("id:mobile-turn-prev")
	screen.WaitFor("text:89 / 90", 5*time.Second)
	screen.Press("id:mobile-turn-prev")
	screen.WaitFor("text:88 / 90", 5*time.Second)
	screen.Press("id:mobile-turn-next")
	screen.WaitFor("text:89 / 90", 5*time.Second)
	screen.Post(func() { a.scroll.ScrollToIndex(50, false) })
	screen.WaitUntil(5*time.Second, func() bool {
		return screen.Enabled("id:mobile-turn-next")
	})
}

func TestMobileTranscriptOutlineKeepsTurnAfterPrependAndSearch(t *testing.T) {
	var a *mobileApp
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		return a.transcriptList()
	}, nsgotest.Size(360, 640))
	screen.Post(func() {
		a.active.Set("session-a")
		a.messages.Set(navigationTestMessages(40, 90))
		a.messagesBefore.Set(40)
	})
	screen.Settle()
	screen.Press("id:mobile-outline-toggle")
	screen.WaitFor("id:mobile-outline-dialog", 5*time.Second)
	screen.Post(func() {
		a.messages.Set(navigationTestMessages(30, 90))
		a.messagesBefore.Set(30)
	})
	screen.Settle()
	screen.Press("id:mobile-outline-list >> role:button 跳到第 41 轮")
	screen.WaitFor("text:41 / 90", 5*time.Second)
	screen.Post(func() {
		a.findOpen.Set(true)
		a.findText.Set("思考过程")
	})
	screen.Settle()
	screen.Press("id:mobile-outline-toggle")
	screen.Press("id:mobile-outline-list >> role:button 跳到第 31 轮")
	screen.WaitFor("text:导航提问 30", 5*time.Second)
	screen.Press("id:mobile-turn-next")
	screen.WaitFor("text:32 / 90", 5*time.Second)
	screen.Press("id:mobile-outline-toggle")
	screen.Post(func() {
		a.active.Set("session-b")
		a.messages.Set(nil)
		a.messagesBefore.Set(0)
	})
	screen.WaitForGone("id:mobile-outline-dialog", 5*time.Second)
	if screen.Enabled("id:mobile-outline-toggle") {
		t.Fatal("empty session kept the previous outline available")
	}
}

func TestMobileTranscriptOutlineLoadsOlderAndShowsFailure(t *testing.T) {
	client, reads := newSessionReadServer(t)
	var a *mobileApp
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.client = client
		a.active.Set("session-a")
		a.messages.Set(navigationTestMessages(40, 90))
		a.messagesBefore.Set(40)
		return a.transcriptList()
	}, nsgotest.Size(360, 640))
	screen.Press("id:mobile-outline-toggle")
	screen.Press("id:mobile-outline-dialog >> id:mobile-older")
	read := nextSessionRead(t, reads)
	if read.before != "40" {
		t.Fatalf("older cursor = %q, want 40", read.before)
	}
	read.reply <- sessionReadReply{status: http.StatusForbidden, body: map[string]string{"error": "history unavailable"}}
	screen.WaitFor("id:mobile-outline-dialog >> id:mobile-error", 5*time.Second)
	screen.Press("id:mobile-outline-dialog >> id:mobile-older")
	read = nextSessionRead(t, reads)
	read.reply <- sessionReadReply{status: http.StatusOK, body: remotewire.Transcript{Before: 0, Messages: navigationTestMessages(0, 40)}}
	screen.WaitForGone("id:mobile-outline-dialog >> id:mobile-older", 5*time.Second)
	screen.ScrollTo("id:mobile-outline-list", core.Point{})
	screen.Press("id:mobile-outline-list >> role:button 跳到第 1 轮")
	screen.WaitFor("text:导航提问 0", 5*time.Second)
	screen.WaitFor("text:1 / 90", 5*time.Second)
}

func TestMobileTranscriptNavigationFitsPhoneSizes(t *testing.T) {
	for _, size := range []struct{ width, height core.Points }{{320, 640}, {640, 360}, {900, 700}} {
		t.Run(fmt.Sprintf("%gx%g", size.width, size.height), func(t *testing.T) {
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a := newMobileApp(cx)
				a.messages.Set(navigationTestMessages(0, 90))
				return a.transcriptList()
			}, nsgotest.Size(size.width, size.height))
			navigation := screen.Find("id:mobile-transcript-navigation").Bounds()
			next := screen.Find("id:mobile-turn-next").Bounds()
			if next.Origin.X+next.Size.Width > navigation.Origin.X+navigation.Size.Width {
				t.Fatal("turn controls overflow the transcript")
			}
			screen.Press("id:mobile-outline-toggle")
			panel := screen.Find("id:mobile-outline-dialog").Bounds()
			list := screen.Find("id:mobile-outline-list").Bounds()
			if list.Size.Height <= 0 || list.Origin.Y < panel.Origin.Y || list.Origin.Y+list.Size.Height > panel.Origin.Y+panel.Size.Height {
				t.Fatalf("outline list does not fit its panel: list=%+v panel=%+v", list, panel)
			}
		})
	}
}

func navigationTestMessages(start, end int) []remotewire.Message {
	var messages []remotewire.Message
	for turn := start; turn < end; turn++ {
		messages = append(messages,
			remotewire.Message{Turn: turn, Role: "user", Text: fmt.Sprintf("导航提问 %d", turn)},
			remotewire.Message{Turn: turn, Role: "thinking", Text: "思考过程"},
			remotewire.Message{Turn: turn, Role: "assistant", Text: fmt.Sprintf("导航回复 %d\n\n这轮回复保留足够高度，用于验证实际列表滚动后的轮次位置。", turn)},
		)
	}
	return messages
}
