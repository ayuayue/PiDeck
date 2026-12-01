package viewkit

import "github.com/nsgo-dev/nsgo/core"

// Panel metrics keep navigation, file lists and repository controls on one
// desktop scale. Reading text continues to follow the user's chat settings.
const (
	PanelInset          core.Points = 16
	PanelGap            core.Points = 12
	PanelControlSize    core.Points = 32
	PanelActionSize     core.Points = 24
	PanelFieldHeight    core.Points = 36
	PanelRowHeight      core.Points = 32
	PanelIconSize       core.Points = 16
	PanelDetailIconSize core.Points = 14
	PanelTitleSize      core.Points = 16
	PanelTextSize       core.Points = 13
	PanelCaptionSize    core.Points = 12
	PanelMicroSize      core.Points = 11
	PanelLineHeight     core.Points = 20
)

// TouchTargetSize keeps pressable controls usable on touch screens.
const TouchTargetSize core.Points = 44
