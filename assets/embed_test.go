package assets

// The artwork the app embeds: the packaged icon for the app's mark, and
// the mark alone for a menu bar that paints its own icons.

import (
	"bytes"
	"image/png"
	"os"
	"testing"
)

func TestPlatformIconArtwork(t *testing.T) {
	for _, name := range []string{"Icon.png", "Icon-windows.png"} {
		raw, err := os.ReadFile(name)
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		icon, err := png.Decode(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("decode %s: %v", name, err)
		}
		if bounds := icon.Bounds(); bounds.Dx() != 1024 || bounds.Dy() != 1024 {
			t.Errorf("%s = %dx%d, want 1024x1024", name, bounds.Dx(), bounds.Dy())
		}
		if _, _, _, alpha := icon.At(0, 0).RGBA(); alpha != 0 {
			t.Errorf("%s outside corner is not transparent", name)
		}
	}
}

func TestArtwork(t *testing.T) {
	logo, err := png.Decode(bytes.NewReader(LogoPNG))
	if err != nil {
		t.Fatalf("logo: %v", err)
	}
	if b := logo.Bounds(); b.Dx() != 512 || b.Dy() != 512 {
		t.Fatalf("logo = %dx%d, want 512x512", b.Dx(), b.Dy())
	}
	if _, _, _, a := logo.At(0, 0).RGBA(); a != 0 {
		t.Fatal("the logo's outside corner should be transparent")
	}
	red, green, blue, alpha := logo.At(256, 64).RGBA()
	if alpha == 0 || red != alpha || green != alpha || blue != alpha {
		t.Fatal("the logo's tile should have a white background")
	}

	glyph, err := png.Decode(bytes.NewReader(TrayGlyphPNG))
	if err != nil {
		t.Fatalf("tray: %v", err)
	}
	b := glyph.Bounds()
	if b.Dx() != 44 || b.Dy() != 44 {
		t.Fatalf("tray = %dx%d, want 44x44", b.Dx(), b.Dy())
	}
	// A template image is its alpha: the tile must be gone, or the menu bar
	// draws a solid block where an icon should be.
	for _, corner := range [][2]int{{0, 0}, {b.Dx() - 1, 0}, {0, b.Dy() - 1}, {b.Dx() - 1, b.Dy() - 1}} {
		if _, _, _, a := glyph.At(corner[0], corner[1]).RGBA(); a != 0 {
			t.Errorf("corner %v is opaque: the tile came back", corner)
		}
	}
	drawn := 0
	for y := 0; y < b.Dy(); y++ {
		for x := 0; x < b.Dx(); x++ {
			if _, _, _, a := glyph.At(x, y).RGBA(); a > 0 {
				drawn++
			}
		}
	}
	if drawn < 100 {
		t.Fatalf("the glyph covers %d pixels, too few to read", drawn)
	}

	// The notification area's colored icon: the mark itself, filling the
	// canvas. Windows and Linux draw it at 16 to 32 pixels, where the tile's
	// margins would leave the mark about half the width and looking like a
	// dot, which is why the four files differ.
	trayLogo, err2 := png.Decode(bytes.NewReader(TrayLogoPNG))
	if err2 != nil {
		t.Fatalf("tray logo: %v", err2)
	}
	lb := trayLogo.Bounds()
	if lb.Dx() != 128 || lb.Dy() != 128 {
		t.Fatalf("tray logo = %dx%d, want 128x128", lb.Dx(), lb.Dy())
	}
	minX, minY, maxX, maxY := lb.Dx(), lb.Dy(), -1, -1
	for y := lb.Min.Y; y < lb.Max.Y; y++ {
		for x := lb.Min.X; x < lb.Max.X; x++ {
			r, g, b, a := trayLogo.At(x, y).RGBA()
			if a == 0 || max(r, g, b)-min(r, g, b) <= 40*0x101 {
				continue // empty, or the gray shadow a colored mark never has
			}
			minX, minY = min(minX, x), min(minY, y)
			maxX, maxY = max(maxX, x), max(maxY, y)
		}
	}
	if maxX < 0 {
		t.Fatal("the tray logo has no colored mark")
	}
	if got := float64(maxX-minX+1) / float64(lb.Dx()); got < 0.85 {
		t.Errorf("the mark spans %.0f%% of the tray logo's width, want at least 85%%", got*100)
	}
}
