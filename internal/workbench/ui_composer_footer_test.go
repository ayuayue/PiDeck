//go:build !js && !android && !ios

package workbench

import (
	"testing"
)

// The auto-title marker must not become a title line above the metrics: the
// numbers stay beside the session context.
func TestComposerFooterKeepsMetricsBesideContext(t *testing.T) {
	screen, a, s := draftToolFixture(t)
	s.extStatus = map[string]string{autoTitleStatusKey: "PiDeck RPC/ACP Agent 编排方案调研"}
	screen.Post(func() { a.refreshExtStatus(s) })
	screen.Settle()

	project := screen.Find("id:project-chip").Bounds()
	metrics := screen.Find("id:composer-metrics").Bounds()
	overlap := metrics.Origin.Y < project.Origin.Y+project.Size.Height && project.Origin.Y < metrics.Origin.Y+metrics.Size.Height
	if !overlap {
		t.Fatalf("metrics moved to another row: project=%v metrics=%v", project, metrics)
	}
	if metrics.Origin.X <= project.Origin.X {
		t.Fatalf("metrics are not to the right of the context: project=%v metrics=%v", project, metrics)
	}
}
