package viewkit

import (
	"fmt"
	"math"
	"strings"
	"testing"

	"github.com/nsgo-dev/nsgo/base/textview"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMarkdownHostInteraction(t *testing.T) {
	const target = "https://example.com/guide"
	var links, images []string
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		return MarkdownLive(nil, func() string {
			return "[Open guide](" + target + ")\n\n<img src=\"asset:picture.png\" alt=\"Illustration\" width=\"40\" height=\"40\">"
		}, nil, 0, 0, core.Style{}, nil, MarkdownBehavior{
			OnLinkPress:  func(e textview.LinkPressEvent) { links = append(links, e.URL) },
			OnImagePress: func(image textview.Image) { images = append(images, image.Src) },
		})
	}, nsgotest.Size(800, 600))
	link := screen.Find("text:Open guide")
	screen.PressAt("text:Open guide", core.Point{X: 5, Y: link.Frame.Size.Height / 2})
	screen.Press("label:Illustration")
	if strings.Join(links, "|") != target || strings.Join(images, "|") != "asset:picture.png" {
		t.Fatalf("host callbacks received links=%q images=%q", links, images)
	}
	if len(screen.OpenedURLs) != 0 {
		t.Fatalf("host-handled links also opened automatically: %q", screen.OpenedURLs)
	}
}

func TestMarkdownDefaultLinkOpening(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("external URL assertions use the headless platform")
	}
	const target = "https://example.com/guide"
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		return Markdown("[Open guide]("+target+")", nil, false)
	})
	screen.Press("text:Open guide")
	if strings.Join(screen.OpenedURLs, "|") != target {
		t.Fatalf("default opened URLs = %q, want %q", screen.OpenedURLs, target)
	}
}

func TestMarkdownReadingScale(t *testing.T) {
	for _, size := range []core.Points{0, 16, 20} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				cx.SetTheme(Theme())
				return core.View{Style: core.Style{FontFamily: cx.Theme().Sans}, Children: []core.Node{
					MarkdownSized("## A heading\n\nA paragraph with `session.ID`.", func() bool { return false }, false, size, 0, core.Style{}),
				}}
			}, nsgotest.Size(800, 600))
			want := size
			if want == 0 {
				want = ChatFontDefault
			}
			body := screen.SpanStyle("text:A paragraph with ")
			code := screen.SpanStyle("text:session.ID")
			heading := screen.SpanStyle("text:A heading")
			if math.Abs(float64(body.Font.Size-want)) > 0.1 {
				t.Errorf("body size = %v, want %v", body.Font.Size, want)
			}
			wantCode := want * 0.875
			if math.Abs(float64(code.Font.Size-wantCode)) > 0.1 {
				t.Errorf("code size = %v, want %v", code.Font.Size, wantCode)
			}
			if math.Abs(float64(heading.Font.Size-want*1.15)) > 0.1 {
				t.Errorf("h2 size = %v, want reference scale %v", heading.Font.Size, want*1.15)
			}
			if !strings.Contains(body.Font.Family, "Microsoft YaHei UI") || !strings.Contains(code.Font.Family, "Microsoft YaHei UI") {
				t.Errorf("missing CJK fallbacks: body=%q code=%q", body.Font.Family, code.Font.Family)
			}
		})
	}
}
