// Package assets owns the artwork embedded by every target.
package assets

import (
	_ "embed"
)

// LogoPNG is the app's mark in the window, the rail, the welcome page and
// the phone: the same artwork the installer and the store icons show.
//
// logo.png is Icon.png — the packaged icon — at 512 pixels, so the app and
// its package cannot drift apart. Both it and the two tray files follow the
// icon through scripts/icons.py; run that when the artwork changes.
//
//go:embed logo.png
var LogoPNG []byte

// TrayLogoPNG is the mark in its own colors, the tile dropped, nearly
// filling its canvas. Windows and Linux draw the tray icon at 16 to 32
// pixels; the white tile around logo.png left the mark about half the
// icon's width there, which read as a dot. macOS takes TrayGlyphPNG below
// instead, since its menu bar paints icons itself.
//
//go:embed tray-logo.png
var TrayLogoPNG []byte

// TrayGlyphPNG is the same mark without its tile, for a menu bar that
// draws its own icons in its own colors: macOS reads the alpha as the
// shape, so a template image is the glyph alone, never the rounded square.
// It is 44 pixels, two for each of the menu bar's 22.
//
//go:embed tray.png
var TrayGlyphPNG []byte
