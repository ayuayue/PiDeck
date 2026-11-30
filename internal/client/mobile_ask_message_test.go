package client

import (
	"strings"
	"testing"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileAskLongMessageRemainsReadable(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	message := strings.Repeat("请完整阅读操作说明。\n", 60) + "最后一行：确认目标正确。"
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a := newMobileApp(cx)
		return a.simpleAskCard(cx, &remotewire.Ask{Method: "confirm", Title: "确认操作", Message: message})
	}, nsgotest.Size(320, 600))
	text := screen.Find("text:最后一行：确认目标正确。")
	if text.Text != message || text.MaxLines != 0 || text.Ellipsize == core.EllipsizeTail {
		t.Fatalf("confirmation text is truncated: maxLines=%d ellipsize=%v", text.MaxLines, text.Ellipsize)
	}
	scroll := screen.Find("id:mobile-ask-message-scroll").Bounds()
	if scroll.Size.Height > 160 || text.Bounds().Size.Height <= scroll.Size.Height {
		t.Fatalf("long message must scroll in a bounded area: text=%v scroll=%v", text.Bounds(), scroll)
	}
	screen.Scroll("id:mobile-ask-message-scroll", screen.Find("id:mobile-ask-message-scroll").Content.Height)
	end := screen.Find("text:最后一行：确认目标正确。").WindowFrame()
	if end.Origin.Y+end.Size.Height > scroll.Origin.Y+scroll.Size.Height+1 {
		t.Fatalf("last line remains outside the scrolled viewport: text=%v scroll=%v", end, scroll)
	}
	shot(screen, "ui-audit/long-confirmation")
	for _, id := range []string{"mobile-ask-allow", "mobile-ask-deny"} {
		button := screen.Find("id:" + id).Bounds()
		if button.Origin.Y < scroll.Origin.Y+scroll.Size.Height || button.Origin.Y+button.Size.Height > 600 {
			t.Fatalf("%s is outside the area below the message: %v", id, button)
		}
	}
}
