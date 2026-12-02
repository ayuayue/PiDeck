package client

import (
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

func mobileOperationProgress(cx *core.Scope, label, testID string) core.Node {
	colors := ui.ColorsOf(cx)
	return core.View{TestID: testID, Role: core.RoleStatus, Label: label,
		Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Padding: core.Symmetric(6, 8), MinWidth: core.Pt(0)},
		Children: []core.Node{
			viewkit.ActivityIndicator(viewkit.PanelDetailIconSize, nil, testID+"-indicator", nil),
			core.Text{Content: label, Style: core.Style{FlexShrink: 1, MinWidth: core.Pt(0), FontSize: 11.5, LineHeight: 16}, StyleFunc: ui.Colored(colors.Muted)},
		}}
}
