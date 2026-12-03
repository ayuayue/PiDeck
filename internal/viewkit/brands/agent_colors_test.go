package brands

import (
	"testing"

	"github.com/nsgo-dev/nsgo/core"
)

func TestAgentMarksPreserveAuthoredColors(t *testing.T) {
	for _, test := range []struct {
		hint   string
		colors []uint32
	}{
		{"codex-native", []uint32{0xffffff, 0xb1a7ff, 0x7a9dff, 0x3941ff}},
		{"codex", []uint32{0xffffff, 0xb1a7ff, 0x7a9dff, 0x3941ff}},
		{"gemini", []uint32{0x3186ff, 0x08b962, 0xf94543, 0xfabc12}},
		{"geminicli", []uint32{0x1e1e2e, 0xee4d5d, 0xb381dd, 0x207cfe}},
		{"qwen-code", []uint32{0x6336e7, 0x6f69f7}},
		{"qoder", []uint32{0x2adb5c}},
		{"qoder-cn", []uint32{0x2adb5c}},
		{"minimax", []uint32{0xe2167e, 0xfe603c}},
		{"kimi", []uint32{0x1783ff}},
	} {
		t.Run(test.hint, func(t *testing.T) {
			for _, tint := range []core.Color{core.RGB(0x222222), core.RGB(0xeeeeee)} {
				node := Mark(test.hint, 12, func() core.Color { return tint }).(core.Icon)
				drawing := core.NewDrawing(core.ApproxTextEngine{})
				node.SVG.Draw(drawing, core.Size{Width: 12, Height: 12}, node.StyleFunc().Color)
				seen := map[core.Color]bool{}
				for _, op := range drawing.Ops {
					seen[op.Color] = true
					if op.Gradient != nil {
						for _, stop := range op.Gradient.Stops {
							// Alpha is authored independently, as in Qwen's translucent gradient.
							seen[stop.Color|0xff] = true
						}
					}
				}
				for _, color := range test.colors {
					if !seen[core.RGB(color)] {
						t.Errorf("%s lost authored color #%06x with tint %#x", test.hint, color, tint)
					}
				}
			}
		})
	}
}

func TestMonochromeAgentMarksFollowForeground(t *testing.T) {
	for _, hint := range []string{"cursor-agent", "cline", "kilo", "opencode", "zai", "github-copilot", "copilot", "copilot-cli", "windsurf", "kimi", "qoder", "mimo", "antigravity"} {
		t.Run(hint, func(t *testing.T) {
			tint := core.RGB(0x222222)
			node := Mark(hint, 12, func() core.Color { return tint }).(core.Icon)
			for _, color := range []core.Color{core.RGB(0x222222), core.RGB(0xeeeeee)} {
				tint = color
				if got := node.StyleFunc().Color; got != color {
					t.Errorf("%s uses %#x, want foreground %#x", hint, got, color)
				}
				drawing := core.NewDrawing(core.ApproxTextEngine{})
				node.SVG.Draw(drawing, core.Size{Width: 12, Height: 12}, node.StyleFunc().Color)
				foreground := false
				for _, op := range drawing.Ops {
					foreground = foreground || op.Color == color
				}
				if !foreground {
					t.Errorf("%s does not draw its foreground with %#x", hint, color)
				}
			}
		})
	}
}

func TestCopilotAgentsUseGitHubMark(t *testing.T) {
	for _, hint := range []string{"copilot", "github-copilot", "copilot-cli"} {
		if got := ID(hint); got != "githubcopilot" {
			t.Errorf("%s resolves to %s, want githubcopilot", hint, got)
		}
	}
}
