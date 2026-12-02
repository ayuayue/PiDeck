//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"image"
	"image/color"
	"math"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

var wallpaperContrastRoles = []string{"background", "surface", "hover", "pressed", "inset", "raised", "field"}
var wallpaperContrastBackdrops = []uint32{0x000000, 0xffffff, 0xff004f}
var wallpaperContrastOpacities = []float64{0.35, 0.8, 1}

func wallpaperContrastPalette(p core.Palette) []core.Color {
	inset, _ := p.Color("inset")
	raised, _ := p.Color("raised")
	field, _ := p.Color("field")
	return []core.Color{p.Background, p.Surface, p.SurfaceHover, p.SurfacePressed, inset, raised, field}
}

func TestWallpaperPanelPixels(t *testing.T) {
	for _, dark := range []bool{false, true} {
		name := "light"
		if dark {
			name = "dark"
		}
		t.Run(name, func(t *testing.T) {
			pictures := make([]*image.RGBA, len(wallpaperContrastBackdrops)+1)
			for i, rgb := range wallpaperContrastBackdrops {
				im := image.NewRGBA(image.Rect(0, 0, 1, 1))
				im.SetRGBA(0, 0, color.RGBA{R: byte(rgb >> 16), G: byte(rgb >> 8), B: byte(rgb), A: 255})
				pictures[i] = im
			}
			checker := image.NewRGBA(image.Rect(0, 0, 882, 64))
			for y := range 64 {
				for x := range 882 {
					rgb := wallpaperContrastBackdrops[(x/4+y/4)%len(wallpaperContrastBackdrops)]
					checker.SetRGBA(x, y, color.RGBA{R: byte(rgb >> 16), G: byte(rgb >> 8), B: byte(rgb), A: 255})
				}
			}
			pictures[len(pictures)-1] = checker
			var a *app
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = &app{cx: cx, cfg: config{BackgroundImage: "contrast.png", Appearance: name},
					theme: core.NewSignal(cx, name), themes: core.NewSignalFunc(cx, []themeSpec(nil), nil), bgOpacity: core.NewSignal(cx, 1.0)}
				a.applyTheme()
				p := cx.Palette()
				ink, _ := p.Color("faint")
				panels := wallpaperContrastPalette(p)
				var rows []core.Node
				for b, picture := range pictures {
					for _, opacity := range wallpaperContrastOpacities {
						var cells []core.Node
						for i, bg := range panels {
							cells = append(cells, core.View{TestID: fmt.Sprintf("contrast-%d-%g-%s", b, opacity, wallpaperContrastRoles[i]),
								Style: core.Style{Width: core.Pt(126), Height: core.Pt(64), FlexShrink: 0, Background: bg, Position: core.Relative},
								Children: []core.Node{
									core.View{Style: core.Style{Position: core.Absolute, Left: core.Pt(4), Top: core.Pt(4), Width: core.Pt(4), Height: core.Pt(4), Background: ink}},
									core.Text{Content: "Aa 0123", Style: core.Style{Margin: core.Edges{Top: 20, Left: 8}, FontSize: 13, Color: ink}},
								}})
						}
						fill := core.Style{Position: core.Absolute, Left: core.Pt(0), Top: core.Pt(0), Right: core.Pt(0), Bottom: core.Pt(0)}
						rows = append(rows, core.View{Style: core.Style{Width: core.Pt(882), Height: core.Pt(64), FlexShrink: 0, Position: core.Relative}, Children: []core.Node{
							core.Image{Source: core.ImageSource{Pixels: picture}, ResizeMode: core.Cover, Style: fill},
							core.View{Style: fill.Merge(core.Style{Background: wallpaperVeil(dark, opacity)})},
							core.View{Style: core.Style{Direction: core.Row}, Children: cells},
						}})
					}
				}
				return core.View{Style: ui.FillRest, Children: rows}
			}, nsgotest.Size(882, 768), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, ReduceMotion: true}))
			last := screen.Find("id:contrast-3-1-field").Bounds()
			if last.Origin.X+last.Size.Width > 883 || last.Origin.Y+last.Size.Height > 769 {
				t.Fatalf("contrast samples escape the capture: %v", last)
			}
			onNativeUI(t, screen, a, func() {
				before := a.cx.Theme()
				a.setBackgroundOpacity(0.35)
				if a.cx.Theme() != before {
					t.Error("opacity changed theme identity")
				}
			})
			shot(screen, "ui-audit/wallpaper-contrast-"+name)
		})
	}
}

func TestWallpaperPanelsRetainTextContrast(t *testing.T) {
	for _, dark := range []bool{false, true} {
		name := "light"
		if dark {
			name = "dark"
		}
		t.Run(name, func(t *testing.T) {
			var palette core.Palette
			nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a := &app{cx: cx, cfg: config{BackgroundImage: "contrast.png", Appearance: name},
					theme: core.NewSignal(cx, name), themes: core.NewSignalFunc(cx, []themeSpec(nil), nil)}
				a.applyTheme()
				palette = cx.Palette()
				return core.View{}
			})
			ink, _ := palette.Color("faint")
			for _, rgb := range wallpaperContrastBackdrops {
				for _, opacity := range wallpaperContrastOpacities {
					back := contrastComposite(wallpaperVeil(dark, opacity), core.RGB(rgb))
					for i, panel := range wallpaperContrastPalette(palette) {
						bg := contrastComposite(panel, back)
						fg := contrastComposite(ink, bg)
						if ratio := contrastRatio(fg, bg); ratio < 4.5 {
							t.Errorf("%s over #%06x at opacity %g: contrast %.2f, want >=4.5", wallpaperContrastRoles[i], rgb, opacity, ratio)
						}
					}
				}
			}
		})
	}
}

func contrastComposite(front, back core.Color) core.Color {
	r, g, b, a := front.Components()
	br, bg, bb, _ := back.Components()
	return core.RGB(uint32((r*a+br*(1-a))*255+0.5)<<16 | uint32((g*a+bg*(1-a))*255+0.5)<<8 | uint32((b*a+bb*(1-a))*255+0.5))
}

func contrastRatio(a, b core.Color) float64 {
	luminance := func(c core.Color) float64 {
		r, g, b, _ := c.Components()
		linear := func(v float64) float64 {
			if v <= 0.04045 {
				return v / 12.92
			}
			return math.Pow((v+0.055)/1.055, 2.4)
		}
		return 0.2126*linear(r) + 0.7152*linear(g) + 0.0722*linear(b)
	}
	x, y := luminance(a), luminance(b)
	return (max(x, y) + 0.05) / (min(x, y) + 0.05)
}
